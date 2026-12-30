# Workflow file: top-level fields

<!-- description: Every field that can appear at the top level of workflow.yaml, with its type, whether it is required, what it does, and an example that was run. -->

This page lists every field that can appear at the top level of `workflow.yaml`. There are 17, taken from the list the loader checks files against. For each one it gives the type, whether it is required, what it does, and an example that was run.

The same lists are published as a JSON Schema of the whole file, `docs/reference/workflow/workflow.schema.json` in the repository, built from them by `npm run docs:schema`; a test regenerates it and fails when it differs, so the file and the loader cannot drift; the installed version prints it with `realm workflow schema`, and an MCP client reads it with `get_workflow_schema` (added after version 0.50.0).

For the fields of a step, see [Step fields](step-fields.md).

## Summary

| Field                                   | Type           | Required | What it holds                                                                                      |
| --------------------------------------- | -------------- | -------- | -------------------------------------------------------------------------------------------------- |
| [`id`](#id)                             | string         | Yes      | The name runs are started by.                                                                      |
| [`name`](#name)                         | string         | Yes      | The name shown to people.                                                                          |
| [`description`](#description)           | string         | No       | What the workflow is for.                                                                          |
| [`version`](#version)                   | number         | Yes      | A number you choose.                                                                               |
| [`params_schema`](#params_schema)       | JSON Schema    | No       | The shape of a run's parameters.                                                                   |
| [`protocol`](#protocol)                 | map            | No       | Instructions given to an assistant.                                                                |
| [`services`](#services)                 | map            | No       | The services that `auto` steps call.                                                               |
| [`mcp_servers`](#mcp_servers)           | list           | No       | Tool servers for agent steps.                                                                      |
| [`templates`](#templates)               | map            | No       | Groups of steps to reuse.                                                                          |
| [`steps`](#steps)                       | map            | Yes      | The steps.                                                                                         |
| [`profiles_dir`](#profiles_dir)         | string         | No       | The folder that holds agent profiles.                                                              |
| [`extensions`](#extensions)             | string or list | No       | Your own code to load.                                                                             |
| [`workflow_context`](#workflow_context) | map            | No       | Files whose text any prompt can include. `input_map` can hand a step the text or the place of one. |
| [`context_wrapper`](#context_wrapper)   | string         | No       | How that text is marked off in a prompt.                                                           |
| [`open_runs`](#open_runs)               | string         | No       | Whether open runs stay on their version when you register the workflow again.                      |
| [`defaults`](#defaults)                 | map            | No       | What agent steps get that name nothing themselves: the model, and how hard it thinks.              |
| [`trigger`](#trigger)                   | map            | No       | The webhook that starts runs.                                                                      |

The examples below are parts of one file, shown whole in [A file that uses every field](#a-file-that-uses-every-field).

## `id`

- **Type:** string. **Required.**
- The name the workflow is registered under. `start_run` takes it as `workflow_id`, and CLI commands take it wherever they ask for a workflow ID. The registered copy is stored in the Realm home's store under this `id`.
- An ID should not contain `/`. Realm keeps that character for a project's name in front of a workflow's, as in `shop-b/support`. An ID with a `/` still registers and runs, with the warning [`ID_RESERVED_CHARACTER`](loader-diagnostics.md#warning-codes), and a later release will refuse it. The loader checks no other character. Added after version 0.50.0.
- One ID is one workflow in a Realm home. When two projects use the same ID, the last one registered is the one that runs, and `register` [warns](../cli/realm-workflow.md#register).

```yaml
id: review-note
```

Without it, the file is refused: `Invalid workflow: Missing required field: 'id'`.

## `name`

- **Type:** string. **Required.**
- The name shown in `realm workflow list` and returned to assistants by `list_workflows`.

```yaml
name: Review a note
```

Without it: `Invalid workflow: Missing required field: 'name'`.

## `description`

- **Type:** string. **Optional.**
- What the workflow is for. `realm workflow validate` and `realm workflow register` print it under their first line, and `get_workflow_protocol` returns it to an assistant as `description`.

```yaml
description: Reads a note, has it reviewed, and files the result.
```

## `version`

- **Type:** number. **Required.**
- A number you choose and change yourself. It is shown after the ID, as in `review-note v1`, and stored with each run. Realm does not increase it, and it does not decide which text a run uses: registering a changed file makes the new text the newest one, also under the same number.

```yaml
version: 1
```

A value in quotes is refused: `Invalid workflow: 'version' must be a number`.

## `params_schema`

- **Type:** a JSON Schema. **Optional.**
- The shape that a run's parameters must have. Starting a run with parameters that do not fit is refused, and no run is created. Without `params_schema`, any parameters are accepted.
- The schema itself is checked when the file is loaded. See [JSON Schema blocks](json-schema-blocks.md).

```yaml
params_schema:
  type: object
  additionalProperties: false
  required: [path]
  properties:
    path:
      type: string
```

Starting a run with no `path` returns:

```text
VALIDATION_INPUT_SCHEMA: Invalid params for workflow 'review-note': (root) must have required property 'path'
```

## `protocol`

- **Type:** map with two optional keys, `quick_start` and `rules`. **Optional.**
- Changes what `get_workflow_protocol` tells an assistant.

| Key           | Type            | Effect                                                                                                                                                                                                                                                                               |
| ------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `quick_start` | string          | Replaces the opening instruction. An empty string is ignored.                                                                                                                                                                                                                        |
| `rules`       | list of strings | Replaces the six standard rules, after the line `Rules from the workflow's author:`. Realm's own rules are always added after yours: the rule for an `awaiting` entry, a line for the server's gate-answers value (none under `permitted`), and two rules about concurrent attempts. |

```yaml
protocol:
  quick_start: Start a run with the full path of the note, then follow each step's prompt.
  rules:
    - Never state a fact that is not in the note.
```

Without `protocol`, the opening instruction is:

```text
Call start_run with workflow_id 'review-note'. The engine runs the steps it owns and returns control at the first step requiring agent action; when next_actions names advance_run, call it. Follow the next_action in each response until the workflow completes.
```

The `advance_run` clause was added after version 0.46.0.

and the six standard rules are:

```text
Follow the instruction in each next_actions entry exactly. next_actions lists only what you can call now; when it is empty, agent_action says what to do.
When you receive status 'confirm_required', read gate.agent_hint when the reply has one, present gate.display to the user verbatim when the reply has one, and follow next_actions: the question is answered outside this conversation.
Do NOT auto-confirm any human gate. The user must decide.
Do NOT ask the user for permission between steps unless the system tells you to.
When next_actions names advance_run, call it: the engine owes steps it runs when you call advance_run.
An entry in also (reading the run, ending it) is never a next step: end a run only when the user asks you to. An entry in elsewhere has instruction: null — only an operator can take it; tell the user, and never try it yourself.
```

The fifth rule was added after version 0.46.0; the sixth, and the first rule's second sentence, after version 0.47.0. Setting `rules` removes all six, including the two about human gates.

The second rule above is the one a session gets from a server whose gate-answers value is `asked`, the default, when its client shows no forms, and under `withheld`. Under `permitted` it reads: "When you receive status 'confirm_required', read gate.agent_hint for instructions when the reply has one, present gate.display to the user verbatim when the reply has one, wait for their response, then call submit_human_response by copying the call in next_actions[0].instruction.call_with and filling in their choice." Under `asked` with a client that shows forms, it reads: "When you receive status 'confirm_required', read gate.agent_hint when the reply has one; the user's app shows them the question as a form; follow next_actions." A reply has `gate.agent_hint` only when the gate's step has `instructions`. See [Gate answers over MCP](../mcp/gate-answers.md). Added after version 0.47.0.

## `services`

- **Type:** map from a name you choose to a service definition. **Optional.**
- Each entry names an adapter. A step calls the service with `uses_service`. See [Services, profiles and context](services-profiles-and-context.md).

```yaml
services:
  files:
    adapter: filesystem
    trust: engine_delivered
```

## `mcp_servers`

- **Type:** list of tool-server definitions. **Optional.**
- The tool servers that agent steps can take tools from when `realm agent` drives them. Each entry has `id`, `transport` (only `stdio`), `command`, and optionally `args` and `env`. A step that lists `tools` requires this block. See [Give an agent step tools](../../guides/agent-tools.md).

```yaml
mcp_servers:
  - id: notes
    transport: stdio
    command: npx
    args: ['-y', '@modelcontextprotocol/server-filesystem', './notes']
```

## `templates`

- **Type:** map from a template name to a group of steps with parameters. **Optional.**
- A step entry that has `use_template` is replaced, when the file is loaded, by the template's steps. See [Services, profiles and context](services-profiles-and-context.md).

```yaml
templates:
  check:
    params:
      topic:
        required: true
    steps:
      look:
        description: 'Check the note for {{ topic }}.'
        execution: agent
        depends_on: [read_note]
```

Used with `prefix: spelling`, this template adds a step named `spelling_look`.

## `steps`

- **Type:** map from a step name to a step definition. **Required.**
- The steps of the workflow. The order of the entries does not decide the order in which steps run; `depends_on` does. See [Step fields](step-fields.md).

```yaml
steps:
  read_note:
    description: Read the note from disk.
    execution: auto
    uses_service: files
    operation: read
    input_map:
      path: run.params.path
```

Without it: `Invalid workflow: Missing required field: 'steps'`. A list in place of the map is refused: `Invalid workflow: 'steps' must be a non-null object`.

## `profiles_dir`

- **Type:** string, a path relative to the workflow file. **Optional.** Default: `profiles`.
- The folder in which a step's `agent_profile` is looked up, as `<profiles_dir>/<name>.md`. The folder is read only when a step names a profile.

```yaml
profiles_dir: personas
```

## `extensions`

- **Type:** string, or list of strings. Each is a path relative to the workflow file. **Optional.**
- Files of your own code to load: adapters, handlers and processors. Each file must be inside the workflow's project. See [Project extensions](../project-extensions.md).

```yaml
extensions: ./registry.mjs
```

`realm workflow validate` then reports what it loaded:

```text
Extensions: ./registry.mjs (adapters: 0, handlers: 1, processors: 0)
```

A path that starts at the root of the disk is refused:

```text
Invalid workflow: 'extensions' entry '/abs/registry.mjs' is an absolute path — extension modules must be declared RELATIVE to the workflow directory (e.g. ../dist/registry.js)
```

## `workflow_context`

- **Type:** map from a name to an entry with `source.path` and an optional `description`. **Optional.**
- Files whose text a prompt can include with `{{ workflow.context.<name> }}`, and a step's `input_map` can hand to its code with `workflow.context.<name>.raw`. A step can also be handed the place of the run's own copy of a file or a folder, with `workflow.context.<name>.path`. A run keeps what the files held when it was started. See [Services, profiles and context](services-profiles-and-context.md).

```yaml
workflow_context:
  glossary:
    source:
      path: ./glossary.md
    description: Terms used in the notes.
```

## `context_wrapper`

- **Type:** one of `xml`, `brackets`, `none`. **Optional.** Default: `xml`.
- How the text of a `workflow_context` entry is marked off where a prompt includes it.

```yaml
context_wrapper: brackets
```

With `brackets`, a prompt that includes `{{ workflow.context.glossary }}` was delivered as:

```text
[glossary]
SKU: the code that identifies one product.

[/glossary]
```

Any other value is refused: `Invalid workflow: 'context_wrapper' must be 'xml', 'brackets', or 'none' (found: 'html') (line 4)`.

## `open_runs`

- **Type:** one of `stay`, `follow`. **Optional.** Default: `stay`.
- What happens to an open run when you register the workflow again. With `stay`, the run ends by the version it began with, and [`realm run move`](../cli/realm-run-acting.md#move) brings it to the newest one when you want that. The same holds for [the project's code](../project-extensions.md#which-code-a-run-runs). With `follow`, the run takes the newest version, and today's code, at its next step.

```yaml
open_runs: stay
```

Choose `follow` for a workflow where every correction should reach the runs that are already open, and where a run may begin by one version and end by another. A refund that waits for the manager is an example of why `stay` is the default: with `follow`, taking the finance approval out of the workflow takes it out of that refund too.

Realm reads the field once, when a run starts, and keeps it on the run. A later version of the file that adds, drops or changes it applies to the runs started from then on; moving a run does not make it follow. A `realm agent` that is driving a run goes on with the version it read when it started.

Any other value is refused: `Invalid workflow: 'open_runs' must be 'stay' or 'follow' (found: 'always') (line 4)`.

Added after version 0.51.0. Up to 0.51.0 every run took the newest version, as with `follow`.

## `defaults`

- **Type:** map with `model`, and with `effort` if you want. **Optional.**
- `model` is the model of every agent step that names none, when `realm agent` or `realm listen` drives the run. It is written as a step's own [`model`](step-fields.md#model): `claude-sonnet-5-5` is a model of the run's vendor, `openai:gpt-6.2` one of OpenAI.
- `effort` is how hard that model is asked to think, `low`, `medium`, `high`, `xhigh` or `max`, on every step that has no [`effort`](step-fields.md#effort) of its own. A step that names another model doesn't get it. Without `model` beside it, it is refused.

```yaml
defaults:
  model: claude-sonnet-5-5
  effort: medium
```

A step's own `model` wins over the run's `--model`, and `--model` wins over `defaults.model`. So with this file, `--model claude-opus-5-5` moves every step that names no model to Opus for that run, and a step with `model: claude-haiku-5-5` stays on Haiku.

Under MCP the assistant's own model does the steps; `defaults` changes nothing there. A workflow without an agent step has no use for it, so there it is refused. When every agent step names its own model, it is there for the next step someone adds.

Before the first step, `realm agent` and `realm listen` [ask the vendor](../cli/realm-agent.md#what-it-checks-before-the-first-step) whether it has this model, when a step still to come runs on it.

To say which model a workflow uses, write `defaults`, not `model` at the top of the file: that field is one [Realm writes](#fields-that-realm-writes), and it says which model created the workflow.

Added after version 0.51.0.

## `trigger`

- **Type:** map. **Optional.**
- The webhook that starts runs of this workflow under `realm listen`. See [Webhook trigger](webhook-trigger.md).

```yaml
trigger:
  type: webhook
  path: /review-note
  auth:
    mode: none
  params_map:
    path: body.path
```

## Your own fields

A top-level field whose name starts with `x-` is yours. Realm keeps it in the registered copy and never reads it. `realm workflow validate` and `realm workflow register` name the ones they found:

```yaml
x-owner: docs-team
```

```text
Valid: review-note v1 (4 steps) — 1 extension key carried, never read by realm: x-owner
```

Names that start with `x-realm-` are reserved, and are refused.

## Any other field

A top-level field that is neither in the table nor starts with `x-` makes `realm workflow validate` and `realm workflow register` fail:

```text
⚠ workflow 'w': unknown key 'owner' (line 4) — ignored (not a recognized workflow field).
Invalid: 1 warning, 1 escalated to an error by policy: UNKNOWN_WORKFLOW_KEY 'owner'
```

## Fields that Realm writes

Realm adds seven fields to the registered copy: `source_dir`, `trust_root`, `resolved_profiles`, `schema_version`, `origin`, `model` and `agent`. They are not allowed in the file. Writing one, such as `schema_version`, is refused like any unknown field.

## A file that uses every field

This file, with the files it names beside it, was validated, registered and run to completion.

```yaml
id: review-note
name: Review a note
description: Reads a note, has it reviewed, and files the result.
version: 1

x-owner: docs-team

params_schema:
  type: object
  additionalProperties: false
  required: [path]
  properties:
    path:
      type: string

protocol:
  quick_start: Start a run with the full path of the note, then follow each step's prompt.
  rules:
    - Never state a fact that is not in the note.

services:
  files:
    adapter: filesystem
    trust: engine_delivered

mcp_servers:
  - id: notes
    transport: stdio
    command: npx
    args: ['-y', '@modelcontextprotocol/server-filesystem', './notes']

templates:
  check:
    params:
      topic:
        required: true
    steps:
      look:
        description: 'Check the note for {{ topic }}.'
        execution: agent
        depends_on: [read_note]
        input_schema:
          type: object
          additionalProperties: false
          required: [problems]
          properties:
            problems:
              type: array
              items:
                type: string

profiles_dir: personas
extensions: ./registry.mjs

workflow_context:
  glossary:
    source:
      path: ./glossary.md
    description: Terms used in the notes.
context_wrapper: brackets
open_runs: stay

defaults:
  model: claude-sonnet-5-5

trigger:
  type: webhook
  path: /review-note
  auth:
    mode: none
  params_map:
    path: body.path

steps:
  read_note:
    description: Read the note from disk.
    execution: auto
    uses_service: files
    operation: read
    input_map:
      path: run.params.path

  spelling:
    use_template: check
    prefix: spelling
    params:
      topic: spelling mistakes

  review:
    description: Give a verdict on the note.
    execution: agent
    agent_profile: reviewer
    depends_on: [spelling_look]
    prompt: |
      {{ workflow.context.glossary }}

      Give a verdict on this note:

      {{ context.resources.read_note.content }}
    input_schema:
      type: object
      additionalProperties: false
      required: [verdict]
      properties:
        verdict:
          type: string
          enum: [fine, needs_work]

  file:
    description: File the verdict.
    execution: auto
    depends_on: [review]
    handler: file_result
    input_map:
      verdict: context.resources.review.verdict
```

`realm workflow validate ./` prints the following. The `reviewer` profile it was run with, `personas/reviewer.md`, holds one line: `You are a reviewer.`

```text
Valid: review-note v1 (4 steps) — 1 extension key carried, never read by realm: x-owner
  Reads a note, has it reviewed, and files the result.
Not checked: 1 template reference(s) on data the workflow declares no shape for, or a context entry only a file adds: review.prompt: context.resources.read_note.content
Extensions: ./registry.mjs (adapters: 0, handlers: 1, processors: 0)
ℹ 2 steps ready for structured_output: strict — run 'realm workflow validate --explain' for detail (REALM_NO_NUDGE=1 to silence).
cache: spelling_look — anthropic 646 chars ≈ 350–789 tokens, with Anthropic's tool text · openai 333 chars ≈ 67–133 tokens (estimates: 2.5–5 chars/token, with margin)
cache: review — anthropic 770 chars ≈ 374–838 tokens, with Anthropic's tool text · openai 455 chars ≈ 91–182 tokens (estimates: 2.5–5 chars/token, with margin)
anthropic: when realm agent or realm listen drives a step, realm marks its fixed part for caching, and on steps with tools the conversation at each turn, unless --prompt-cache turns it off; below the model's minimum nothing is cached, silently
openai: on OpenAI's own address realm sends a cache key and, for GPT-5.6 and later, marks the fixed instructions and the stable start of the prompt of each step without tools for 30 minutes, unless --prompt-cache turns it off; otherwise the provider's own rules decide — see https://developers.openai.com/api/docs/guides/prompt-caching (as of 2026-10-16)
anthropic: the cache is kept per workspace (per organization on Bedrock and Google Cloud), as Anthropic's page said on 2026-10-09: drives from different workspaces each pay the write
```

The `cache:` lines are explained under [The cache lines](../cli/realm-workflow.md#the-cache-lines).
