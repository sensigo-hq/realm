# Run a workflow with `realm agent`

<!-- description: Run a workflow from start to end with realm agent and a model provider: a full run, what happens when the model answers wrongly, and resuming a stopped run. -->

`realm agent` runs a workflow from start to end with a model doing the agent steps. You give it a workflow and a model provider; it calls the model, hands each answer to Realm, and carries on until the run ends or needs a person. This guide shows a run, what happens when the model answers wrongly, and how to pick up a run that stopped.

The outputs on this page come from real runs of `realm agent` against a local stand-in for the model, which returned answers chosen for the test. Everything on the Realm side is real.

## Before you start

You need:

- a workflow with at least one agent step. This guide uses the `triage` workflow from [Write an agent step](agent-steps.md);
- an API key for Anthropic or OpenAI, and the name of a model that provider offers;
- the provider's library, installed the same way as the CLI. With a CLI installed with `-g`, that is `npm install -g @anthropic-ai/sdk` for Anthropic or `npm install -g openai` for OpenAI. Without it, `realm agent` stops at the first agent step and names the package; the `npm install` command it suggests needs `-g` too when the CLI was installed with `-g`.

## 1. Set the provider key and choose a model

Set one of these in your shell:

```bash
export ANTHROPIC_API_KEY=your-key
```

or

```bash
export OPENAI_API_KEY=your-key
```

`realm agent` picks the provider from whichever key is set, and OpenAI when both are. To choose yourself, add `--provider anthropic` or `--provider openai`.

With an Anthropic key made without a workspace (the Claude Console calls its scope Organization), also set the workspace it acts in:

```bash
export ANTHROPIC_WORKSPACE_ID=wrkspc_your-workspace-id
```

The ID is in the Claude Console under Settings → Workspaces. Without it, Anthropic refuses every request of such a key. The setting was added after version 0.48.0.

Name the model with `--model <name>`. Realm has no default model, because providers change their models often. A workflow can name the models itself: see [A model for each step](#a-model-for-each-step). Anthropic lists its models at [platform.claude.com/docs/en/models/overview](https://platform.claude.com/docs/en/models/overview), and OpenAI at [developers.openai.com/api/docs/models](https://developers.openai.com/api/docs/models). Version 0.45.0 has a default model (`gpt-4o`, or `claude-sonnet-4-5` for Anthropic).

The commands below use Anthropic and the model `claude-sonnet-5-5`; any model Anthropic lists today works. With an OpenAI key, use `--provider openai --model <a model from OpenAI's list>` in their place.

## 2. Run the workflow

Run it from the workflow's folder, with the run's parameters as JSON:

```bash
realm agent --workflow ./ --register --params '{"ticket":"I was charged twice this month."}' --provider anthropic --model claude-sonnet-5-5
```

`--register` stores a copy of the workflow as part of the run, so that the other `realm` commands can find it afterwards.

It prints:

```text
Realm Agent — Triage a ticket v1
Run ID: 4950eb94-37c0-41a0-8632-0b6f59cc999a
Caching: Anthropic is asked to cache each step's fixed instructions and the stable start of its prompt for 5 minutes, 1 hour or not at all, as auto chooses per step from that step's own earlier runs (realm agent's default; turn it off with --prompt-cache off).


→ [agent] classify
  Classify the ticket and say how urgent it is.
  ✓ → completed

Run complete: 4950eb94-37c0-41a0-8632-0b6f59cc999a

Result (classify):
billing (urgent: true)
The customer was charged twice this month.
```

Notice `Result`. It is the last agent step's answer, shown through that step's `display` template.

The `Caching:` line says what `realm agent` asks Anthropic, or OpenAI on GPT-5.6 and later at OpenAI's own address, to cache, or whether it sends another OpenAI model a cache key, and where the setting came from; see [What the model is sent](#what-the-model-is-sent). It was added after version 0.47.0.

## A model for each step

Not every step needs the same model. In this refund workflow, sorting the customer's e-mail is easy work for Haiku 5.5, the answer to her is written by Sonnet 4.6, and everything else runs on Sonnet 5.5:

```yaml
id: refund
name: Answer a refund request
version: 1

defaults:
  model: claude-sonnet-5-5

steps:
  sort:
    description: Say what the customer asks for.
    execution: agent
    model: claude-haiku-5-5
    prompt: |
      What does this customer ask for, and about which order?
      {{ run.params.email }}

  decide:
    description: Decide whether she gets her money back.
    execution: agent
    depends_on: [sort]
    prompt: |
      Decide whether this customer gets a refund, and say why.
      {{ run.params.email }}

  write:
    description: Write the answer to the customer.
    execution: agent
    depends_on: [decide]
    model: claude-sonnet-4-6
    prompt: |
      Write the answer to this customer. The reason: {{ context.resources.decide.reason }}
      {{ run.params.email }}
```

The run needs no `--model`:

```bash
realm agent --workflow ./ --register --params '{"email":"My order 1187 never arrived. Maria"}' --provider anthropic
```

The `Models:` line says which step runs on which model, before the first request is sent:

```text
Realm Agent — Answer a refund request v1
Run ID: 83cbfd7f-61d4-4a99-8992-97fac24390ff
Models: claude-haiku-5-5 (sort), claude-sonnet-5-5 (decide), claude-sonnet-4-6 (write)
```

`decide` names no model, so it takes the one under `defaults`. To try another model for such steps, add `--model claude-opus-5-5`: `decide` then runs on Opus 5.5 for that run, and `sort` and `write` stay as they are.

The run remembers it. Later, `realm run inspect <run-id>` says under each step which model it was sent to, and why that one. Under `decide`:

```text
     Model: claude-sonnet-5-5 (the workflow's default)
```

A step that names no model, in a workflow without `defaults` and a run without `--model`, is refused before anything starts. So is a model of the other provider: a run sends data to one provider, unless whoever runs it [allows both](#use-another-model-without-editing-the-workflow). A model that the provider doesn't have, such as a mistyped name, is refused before the first step too, and one whose end the provider has announced [gets a warning with the day](../reference/cli/realm-agent.md#what-it-checks-before-the-first-step).

A run that is open keeps the models it began with when you change the workflow. [`realm run move`](../reference/cli/realm-run-acting.md#move) shows which steps would get another model, and brings the run to the new version.

This was added after version 0.51.0, which runs every step on the one `--model`.

## How hard a model thinks

A model that thinks longer costs more and answers later. Sorting an e-mail doesn't need it; deciding on Maria's money does. Write [`effort`](../reference/workflow/step-fields.md#effort) beside the model of a step, `low`, `medium`, `high`, `xhigh` or `max`:

```yaml
sort:
  description: Say what the customer asks for.
  execution: agent
  model: claude-haiku-5-5
  effort: low
```

The start says it, and so does `realm run inspect` later:

```text
Models: claude-haiku-5-5, effort low (sort), claude-sonnet-5-5 (decide), claude-sonnet-4-6 (write)
```

When is `low` enough? We had Sonnet 5.5 write the same 15 short answers to customers twice. With `low` they cost 37% less and came 1.4 seconds sooner than with the model's own way, and a judge that compared them in pairs found no clear difference (December 2026; one kind of text, so try your own). On sorting e-mails `low` changed nothing: Sonnet 5.5 didn't think there anyway.

When do you want `high`? A model can also think too little by itself. GPT-5.4 doesn't think at all unless it is asked to: in our one try it worked out a refund as 75.29 in place of 78.68, and called the refund tool with it. With `high` it was right. So write `high` on the step where a wrong answer costs money, and check what comes out.

`xhigh` and `max` are for the few steps where high isn't enough: a claim with ten documents, say, where a wrong answer costs 400 EUR. They cost more, since what a model thinks is paid for as output, and one answer can take many minutes. A request of such a step has an hour, unless you name a limit. Not every model has both words; the start of the run says it when one hasn't.

To try it on one run first, start the run with `--effort low`: it is for the steps that name neither a model nor an effort. When the run stops before its end, the command it prints has it too.

Without `effort` Realm asks for nothing, and each model keeps its own way. Added after version 0.51.0.

## Use another model without editing the workflow

A workflow you got from someone else names their models. You have an account with OpenAI, or a machine of your own, and don't want to change their file. Write it in your project's `realm.yaml`, the file that holds [the settings of a project](deploy.md). It belongs in the project's top folder: the nearest one, from the workflow's folder up, that has a `package.json` or a `.git`.

This sends the step that writes the answer to OpenAI, and leaves the other two where they were:

```yaml
version: 1

runner:
  models:
    claude-sonnet-4-6: openai:gpt-6.1
```

Set both keys, and start the run as before:

```bash
realm agent --workflow ./ --register --params '{"email":"My order 1187 never arrived. Maria"}' --provider anthropic
```

`--provider anthropic` says whose the other models are, now that both keys are set. The run says where each step goes and what was replaced:

```text
Models: claude-haiku-5-5 at Anthropic (sort), claude-sonnet-5-5 at Anthropic (decide), gpt-6.1 at OpenAI (write)
realm.yaml replaces claude-sonnet-4-6 with gpt-6.1 (write)
```

To sort the e-mails on your own machine as well, give it a name. A name has only letters and underscores:

```yaml
version: 1

runner:
  models:
    claude-sonnet-4-6: openai:gpt-6.1
    claude-haiku-5-5: local_small
    local_small:
      provider: openai
      model: qwen3:8b
      address: http://localhost:11434/v1
```

`provider: openai` says how the machine is spoken to, not who gets the e-mail: Ollama, and many other programs, answer in OpenAI's format.

```text
Models not checked: local_small goes to its own address.
Models: qwen3:8b at local_small (sort), claude-sonnet-5-5 at Anthropic (decide), gpt-6.1 at OpenAI (write)
realm.yaml replaces claude-haiku-5-5 with qwen3:8b (sort)
realm.yaml replaces claude-sonnet-4-6 with gpt-6.1 (write)
```

Your keys for OpenAI and Anthropic are not sent to that machine. If it needs a key, add `key: '${secret:SHOP_LLM_KEY}'` under the name and put the value in your project's `.env`. If the address only points to another one, the step fails: write the final address.

To send a vendor's own requests elsewhere, set `ANTHROPIC_BASE_URL` or `OPENAI_BASE_URL`, and put the key in the same place: both in the shell, or both in the project's `.env`. With the address in the file and the key in the shell, Realm stops before anything is sent, so that a sample you try can't get your key. When both are in the file, a line says where your words go. This was added after version 0.51.0.

```text
The prompts of 'refund' go to models.example.com (ANTHROPIC_BASE_URL in /srv/shop/.env), not to Anthropic itself.
```

Weeks later the run still says it. Under `write`, `realm run inspect <run-id>` prints:

```text
     Model: gpt-6.1 (realm.yaml replaces the step's own claude-sonnet-4-6)
```

A line under `models` changes every step that asks for the same model. To change one step only, name the workflow and the step under [`steps`](../reference/deployment-manifest.md#steps).

A workflow can't send your customers' data to a provider by itself: a step that names one you didn't choose is refused before anything is sent. `realm.yaml` can also hold the list of the providers that may receive data. All the rules are in [Deployment manifest](../reference/deployment-manifest.md#runner). This was added after version 0.51.0.

## Try another model for one run

Before you write anything into `realm.yaml`, you want to see what the same refund looks like on another model. Say it when you start the run. This sends the step that asks for Claude Sonnet 4.6 to GPT-6.1, for this run only:

```bash
realm agent --workflow ./ --register --params '{"email":"My order 1187 never arrived. Maria"}' --provider anthropic --bind claude-sonnet-4-6=openai:gpt-6.1
```

```text
Models: claude-haiku-5-5 at Anthropic (sort), claude-sonnet-5-5 at Anthropic (decide), gpt-6.1 at OpenAI (write)
--bind replaces claude-sonnet-4-6 with gpt-6.1 (write)
```

To run every step on one model, whatever each asks for, use `--force-model openai:gpt-6.1` in place of `--bind`; it needs no `--model`.

If your `realm.yaml` lists the providers that may receive data, and OpenAI isn't one of them, the run is refused before anything is sent. To let OpenAI have this one run, add `--allow-vendor openai`.

When the run stops before its end, the command it prints to go on with has the same options in it, so the later steps use the same models. `realm run inspect <run-id>` says it too:

```text
     Model: gpt-6.1 (--bind replaces the step's own claude-sonnet-4-6)
```

If you like the result, write it down for every run: the same two models as a line under `runner.models` in `realm.yaml`, `claude-sonnet-4-6: openai:gpt-6.1`. This was added after version 0.51.0.

## What the model is sent

For each agent step without tools, `realm agent` sends one request to Anthropic. Its system prompt holds the step's profile, if it has one, followed by fixed instructions and the step's schema:

```text
You are a support lead. You classify tickets by what the customer needs next, …


You are an AI agent executing a step in a structured workflow.
Your task is described below. Call the `__realm_submit__` tool with your result, or respond with a JSON object only — no markdown, no explanation.
The JSON must conform to this schema: {"type":"object","additionalProperties":false,"required":["category","urgent","reason"], …}
```

Its one message is the step's `prompt`, with its values filled in:

```text
Classify this support ticket.

Ticket:
I was charged twice this month.
```

The request also offers the model one tool, `__realm_submit__`, whose input is the step's schema; the model can answer by calling it. At Anthropic's own address the request also opts in to Anthropic's cache diagnostics, which leaves a short-lived fingerprint of what it sent at Anthropic and lets a later request of the same call ask why it missed the cache; `--cache-diagnostics off` stops that (added after version 0.48.0).

The system prompt is the fixed part of the request, with the start of the step's prompt: both are the same for every request of the step. Realm sends the system prompt as one block that asks Anthropic to cache it, and keep it for 5 minutes (`--prompt-cache auto`, the default, on a drive you start, for a step with no earlier run):

```json
"system": [{ "type": "text", "text": "You are a support lead. …", "cache_control": { "type": "ephemeral" } }]
```

A later request of the step within those 5 minutes, a repair pass for one, can then read it from the cache. Anthropic charges more than ordinary input for writing it to the cache and much less for reading it back, so caching costs more for a step that runs less often than the lifetime ([Anthropic's prompt-caching pricing](https://platform.claude.com/docs/en/build-with-claude/prompt-caching#pricing)). `--prompt-cache long` asks for 1 hour (`"ttl": "1h"`), and `--prompt-cache short` for 5 minutes. `auto` asks, for each step without tools, for off, 5 minutes or 1 hour, whichever costs least over that step's own gaps at the prices in the runner's price file, `runner.cache.economics` (see [`realm listen`](../reference/cli/realm-listen.md#what-it-does-for-a-request)). With no earlier run of the step in the last 7 days it asks for 5 minutes on a drive you start yourself and 1 hour on a drive `realm listen` starts. When that file cannot price the choice, it asks for 1 hour when a recent gap is under 54 minutes, and for no caching otherwise. A step that calls tools asks for 5 minutes (added after version 0.48.0). `--prompt-cache off` sends the system prompt as plain text, as before. On a step without tools, the start of the step's prompt is cached too: Realm sends it as a block of its own, marked the same way, and the rest of the prompt after it (added after version 0.48.0). The cached start of a step's prompt ends at its first placeholder whose value can differ between runs; put fixed text first. A request sent without the split — under `--prompt-cache off`, or when Realm withholds it — never reads a split head's cache. That is expected. A step that calls tools also asks Anthropic, at each turn, to cache the conversation so far, so a turn can read what the turn before wrote once that part reaches the model's minimum. Its last request, made only when it has used up its tool calls, is sent with no cache marker. OpenAI caches by its own rules: Realm cannot set its lifetime or turn its caching off. On OpenAI's own endpoint Realm sends a cache key with each request whose prompt has a fixed start, a hint that helps repeated steps reach the same cache, under every setting but `off`; on another endpoint, only for a setting you state (added after version 0.48.0). This was added after version 0.47.0. A loop or a condition of Realm's in the prompt ends that start too, at the line it begins on (added after version 0.50.0).

On OpenAI GPT-5.6 and later at OpenAI's own address, Realm marks the same two parts with OpenAI's own marks, for 30 minutes, and asks OpenAI to write only up to them (added after version 0.48.0).

## When the model answers wrongly

If the answer does not fit the step's schema, Realm refuses it. `realm agent` then asks the model again, and tells it what was wrong. In another run of the same workflow, the model first chose a category that is not on the list:

```text
→ [agent] classify
  Classify the ticket and say how urgent it is.
  ⚠ output rejected (VALIDATION_INPUT_SCHEMA); repairing (attempt 1/2)
  ✓ → completed
```

The second request ended with the reason for the refusal:

```text
Your previous output was rejected by the input schema validator:
- /category: must be equal to one of the allowed values [enum]
Emit corrected JSON only, matching the schema exactly.
```

By default the model gets two such chances for each step. Change the number with `--schema-retries <n>`; `0` turns the repair off.

If the model is still wrong after the last chance, `realm agent` stops:

```text
  ⚠ output rejected (VALIDATION_INPUT_SCHEMA); repairing (attempt 1/2)
  ⚠ output rejected (VALIDATION_INPUT_SCHEMA); repairing (attempt 2/2)

✗ Step 'classify' failed: Invalid input for step 'classify' after 2 schema-repair attempts
```

The command exits with code 1. The run itself is not ended: its phase is still `running`, and nothing wrong was recorded as the step's output. The record says what happened and what it cost:

```text
Drive failures:
  2026-10-14T18:17:12.578Z  classify  anthropic  validation_rejected after 21ms: Invalid input for step 'classify'
    usage: 3 requests billed before the output was rejected — 1236 prompt tokens (totals across 3 requests), 114 output tokens (totals across 3 requests), cache read 0, wrote 0 (included in the prompt); model claude-sonnet-5-5; asked for 1 hour (sent as 1 hour; realm agent's default; auto: the last gap between this step's runs was about 2 minutes; no price file (runner.cache.economics is not set), so 1 hour without prices); nothing was written or read: the cached part may be shorter than the model's minimum
```

The `usage` line was added in 0.46.0. Version 0.45.0 prints the line above it and nothing about cost. The model and what was asked to be cached, after the cache figures, were added after version 0.47.0; see [What a run costs](#what-a-run-costs).

## Pick up a run that stopped

To continue a run, name it with `--run-id`, without `--workflow`. Give the provider and the model again (the model only if you gave one at the start):

```bash
realm agent --run-id a9fd51c7-b84d-49c9-afe5-07156edf8c27 --provider anthropic --model claude-sonnet-5-5
```

It prints:

```text
Realm Agent — Triage a ticket v1
Run ID: a9fd51c7-b84d-49c9-afe5-07156edf8c27
Caching: Anthropic is asked to cache each step's fixed instructions and the stable start of its prompt for 5 minutes, 1 hour or not at all, as auto chooses per step from that step's own earlier runs (realm agent's default; turn it off with --prompt-cache off).


→ [agent] classify
  Classify the ticket and say how urgent it is.
  ✓ → completed

Run complete: a9fd51c7-b84d-49c9-afe5-07156edf8c27

Result (classify):
billing (urgent: true)
The customer was charged twice this month.
```

The run carries on from where it was. Steps that already completed are not run again.

## What a run costs

The measured figures in this section were added in 0.46.0. On 0.45.0 the line reads `Diagnostics: ~23 tokens | no preconditions`.

`realm run inspect` shows, for each step the model answered, how many tokens the provider counted:

```text
     Diagnostics: ~23 tokens (estimate, step input) | 412 prompt tokens (measured, first request) | 38 output tokens | model claude-sonnet-5-5 | no preconditions | cache: not engaged — read 0, wrote 0 (provider-reported, 1 request); asked for 5 minutes (the provider's default lifetime; realm agent's default; auto: Realm found no earlier request of this step from the last 7 days); nothing was written or read: the cached part may be shorter than the model's minimum
```

For the run in which the first answer was refused, the same line shows two requests:

```text
     Diagnostics: ~23 tokens (estimate, step input) | 824 prompt tokens (measured, totals across 2 requests) | 76 output tokens (totals across 2 requests) | model claude-sonnet-5-5 | no preconditions | cache: not engaged — read 0, wrote 0 (provider-reported, totals across 2 requests); asked for 1 hour (sent as 1 hour; realm agent's default; auto: the last gap between this step's runs was about 2 minutes; no price file (runner.cache.economics is not set), so 1 hour without prices); nothing was written or read: the cached part may be shorter than the model's minimum
```

A refused answer still costs a request. `measured` figures come from the provider's own count. `cache: not engaged` means the provider reported that no part of the prompt was read from its cache or written to it. The `estimate` is Realm's rough size of the step's input only, and is much smaller than what was sent.

`model` is the model the provider's answer named. `asked for 5 minutes (the provider's default lifetime; realm agent's default; auto: Realm found no earlier request of this step from the last 7 days)` is what Realm asked Anthropic to cache: 5 minutes, sent without a lifetime because 5 minutes is Anthropic's own default, chosen by `realm agent`'s default (`auto`) rather than by `--prompt-cache`, and what `auto` chose by. When a lifetime was asked and every request reports nothing written or read, the line ends with what can cause it. A step whose fixed part is long enough writes it on its first request and reads it on the next one within the lifetime: its line reads `cache: read …, wrote …`. When part of a write was kept for another lifetime than the one asked, the line says so (`70 of the tokens written were kept for 5 minutes, not the 1 hour asked`). A step recorded by version 0.47.0 or earlier shows none of these. They were added after version 0.47.0.

## Human gates

When the run reaches a human gate, `realm agent` prints the gate and waits. It prints one `realm run respond` command for each choice; run one from another terminal and the run carries on. To take the answer from Slack, see [Answer gates from Slack](slack-gates.md).

## Other providers

`--base-url <url>` points `realm agent` at any service that speaks the OpenAI chat-completions format, for the whole run. Use it with `--provider openai` and `--model <name>`. To send only some steps there, see [Use another model without editing the workflow](#use-another-model-without-editing-the-workflow).

A step with [tools](agent-tools.md) is asked in one of two ways, by the address its requests go to (added after version 0.51.0):

| Address                                                                                                | A step with tools is asked on |
| ------------------------------------------------------------------------------------------------------ | ----------------------------- |
| `https://api.openai.com`, or a host under it such as `https://eu.api.openai.com`, however it was given | Responses (`/v1/responses`)   |
| Any other                                                                                              | Chat Completions, as before   |

The model's name changes nothing. Steps without tools are asked on Chat Completions at every address. A service of your own that stands in front of OpenAI counts as another address: give its steps with tools a model that takes tools on Chat Completions.

## Limit how long a model request may take

Each model request is given up to 600 seconds, or 3600 on a step whose [`effort`](../reference/workflow/step-fields.md#effort) is `xhigh` or `max`. Change that for a whole run with `--llm-timeout <seconds>`, or for one step with `llm_timeout_seconds` in the workflow.

## If you see something else

After `--run-id`, each refusal below that ends `Nothing was started.` is recorded on the run, which keeps it under `Drive failures`, and ends `Run <run-id> keeps this failure under Drive failures; realm run list --stuck lists it until the run next records a step or a question, or ends.` instead; when the run has already ended or is not in the store, nothing is recorded and the sentence says so (added after version 0.50.0). `realm run list --stuck` then lists the run with `drive_failing(startup_failure)` at the end of its line.

- **`Error: realm agent requires an LLM API key. Set OPENAI_API_KEY or ANTHROPIC_API_KEY. Nothing was started.`** No provider key is set in this shell. A key that is empty or holds only spaces counts as not set; version 0.45.0 counted it as set. With `--provider anthropic`, the message names only `ANTHROPIC_API_KEY` (added in 0.46.0).
- **`Error: --model is required: realm has no default model. ANTHROPIC_API_KEY is set, so the provider is Anthropic; name one of its models (Anthropic lists them at https://platform.claude.com/docs/en/models/overview). Or name one in the workflow: 'defaults:' with 'model:' under it. Nothing was started.`** Add `--model` with a model the provider lists, or name one in the workflow (the sentence that says so was added after version 0.51.0). The message names the provider Realm chose and why; it reads differently when another key is set or `--provider` is given. After `--run-id`, the run keeps the refusal under `Drive failures`, and it ends `Run <run-id> keeps this failure under Drive failures; realm run list --stuck lists it until the run next records a step or a question, or ends.` instead. Version 0.45.0 does not print it: it has a default model.
- **`Error: --provider anthropic was given, but ANTHROPIC_API_KEY is not set or is empty (only OPENAI_API_KEY is set). Set ANTHROPIC_API_KEY, or use --provider openai with an OpenAI model. Nothing was started.`** The provider you named has no key in this shell. Set its key, or name the other provider and one of its models. Version 0.45.0 does not print it: it creates the run, and the first model call fails.
- **`Error: one of --workflow or --run-id is required`** Give one of the two.
- **`Error: --workflow and --run-id are mutually exclusive`** To continue a run, give `--run-id` alone.
- **`Error: Workflow 'triage' is not registered in this workflow store, and the store does not know the file it came from, so no path to it is recorded.`** You tried to continue a run that version 0.51.0 or an earlier one started from a file that was never registered. Run `realm workflow register ./`, then try again. A run started by a later version keeps the file's text, and can be continued without registering.
- **`✗ Step 'classify' LLM call failed: Connection error.`** The provider could not be reached. The run is not ended; fix the connection and continue it with `--run-id`.
- **`✗ Step 'classify' LLM call failed: 404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-sonnet-4-5"}, …`**, followed by the line `Anthropic offers no model named claude-sonnet-4-5 to this API key. …` Anthropic has no model by the name you gave. The run stays open, so continue it with `realm agent --run-id <run-id> --provider anthropic --model <the right name>`; running the `--workflow` command again starts a second run. The second line was added in 0.46.0. After version 0.51.0 Realm asks Anthropic before the first step, so a wrong name is refused there with `Error: Anthropic offers no model named …`, and no run is created.

## See also

- [`realm agent` reference](../reference/cli/realm-agent.md) lists every flag.
- [Agent-step controls](../reference/workflow/agent-step-controls.md) covers stricter output modes and what to do after repeated refusals.
- [Give an agent step tools](agent-tools.md)
- [Operate runs](operate-runs.md) covers runs that did not finish.
