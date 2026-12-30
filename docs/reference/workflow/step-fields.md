# Workflow file: step fields

<!-- description: Every field a step can have in workflow.yaml: which step kinds can use it, its type and default, what it does, and one example that uses them all. -->

This page lists every field a step can have. There are 40, taken from the list the loader checks steps against. For each one it says which kinds of step can use it, its type and default, and what it does. One example file that uses all of them is at the end.

For the fields at the top of the file, see [Top-level fields](top-level-fields.md).

## Which field goes on which kind of step

`yes` means the field is used. `no` means the file is refused when it is loaded. `–` means the field is accepted and has no effect on that kind of step; for some of these the loader prints a warning. `n/a` marks `use_template`, whose entry is replaced by a template's steps before the kind of step is looked at.

| Field                   | `auto` | `agent` | `guard` | `finalizer` |
| ----------------------- | ------ | ------- | ------- | ----------- |
| `description`           | yes    | yes     | yes     | yes         |
| `execution`             | yes    | yes     | yes     | yes         |
| `use_template`          | n/a    | n/a     | n/a     | n/a         |
| `depends_on`            | yes    | yes     | yes     | no          |
| `trigger_rule`          | yes    | yes     | no      | no          |
| `when`                  | yes    | yes     | yes     | no          |
| `preconditions`         | yes    | yes     | no      | –           |
| `uses_service`          | yes    | –       | no      | no          |
| `service_method`        | yes    | –       | no      | no          |
| `operation`             | yes    | –       | no      | no          |
| `input_map`             | yes    | no      | no      | no          |
| `handler`               | yes    | yes     | no      | yes         |
| `config`                | yes    | –       | –       | yes         |
| `timeout_seconds`       | yes    | no      | no      | yes         |
| `retry`                 | yes    | yes     | –       | no          |
| `idempotent`            | yes    | no      | no      | no          |
| `prompt`                | yes    | yes     | –       | –           |
| `instructions`          | yes    | yes     | –       | –           |
| `agent_profile`         | no     | yes     | no      | no          |
| `input_schema`          | yes    | yes     | no      | –           |
| `output_schema`         | no     | yes     | no      | no          |
| `structured_output`     | no     | yes     | no      | no          |
| `validation_exhaustion` | no     | yes     | no      | no          |
| `llm_timeout_seconds`   | no     | yes     | no      | no          |
| `model`                 | no     | yes     | no      | no          |
| `effort`                | no     | yes     | no      | no          |
| `on_model_failure`      | no     | yes     | no      | no          |
| `tools`                 | no     | yes     | no      | no          |
| `max_tool_calls`        | –      | yes     | –       | –           |
| `max_fan_out`           | –      | yes     | –       | –           |
| `tool_timeout`          | no     | yes     | no      | no          |
| `trace_schema`          | no     | yes     | no      | no          |
| `trace_validation_mode` | no     | yes     | no      | no          |
| `trust`                 | yes    | yes     | no      | no          |
| `gate`                  | yes    | yes     | no      | no          |
| `display`               | yes    | yes     | –       | –           |
| `remember`              | yes    | yes     | no      | no          |
| `recall`                | yes    | no      | no      | no          |
| `abort_unless`          | no     | no      | yes     | no          |
| `abort_message`         | no     | no      | yes     | no          |
| `on_outcome`            | no     | no      | no      | yes         |

Six fields have a further condition:

- `tools` needs `input_schema` on the same step, and `mcp_servers` at the top of the file.
- `tools` is a list, also when it names one tool: `tools: [shop:get_order]`. Text in its place gets the warning [`TOOLS_NOT_A_LIST`](loader-diagnostics.md#warning-codes). `tools:` with nothing behind it means no tools, as `tools: []` does. (Both added after version 0.51.0.)
- `tool_timeout` needs `tools` on the same step.
- `structured_output` needs an `input_schema` or `output_schema` that the model provider can enforce.
- `gate` needs `trust: human_confirmed` or `trust: human_reviewed` on the same step.
- `remember` on an `auto` step needs `handler` or `uses_service` on the same step.
- `recall` needs a step with no `handler`, `uses_service` or `remember`, and with none of the settings [a lookup has no use for](#what-a-step-looks-up-from-earlier-runs).

## What the step is

| Field          | Type                                    | Default  | What it does                                                                                                                                                                             |
| -------------- | --------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `description`  | string                                  | Required | What the step is for. Shown to assistants and in the record.                                                                                                                             |
| `execution`    | `auto`, `agent`, `guard` or `finalizer` | Required | The kind of step. See [Step kinds](../../concepts/step-kinds.md).                                                                                                                        |
| `use_template` | string                                  | None     | Replaces this entry with the steps of a template. The entry then takes `prefix` and `params` and no other field. See [Services, profiles and context](services-profiles-and-context.md). |

## When the step runs

| Field           | Type                                                                                  | Default       | What it does                                                                                         |
| --------------- | ------------------------------------------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------- |
| `depends_on`    | list of step names                                                                    | None          | Steps that must be settled before this one can run.                                                  |
| `trigger_rule`  | `all_success`, `all_failed`, `all_done`, `one_failed`, `one_success` or `none_failed` | `all_success` | Which results of the `depends_on` steps let this step run.                                           |
| `when`          | condition, or list of conditions                                                      | None          | The step runs only if every condition is true; otherwise it is skipped.                              |
| `preconditions` | list of conditions                                                                    | None          | Checked when the step is called. If one is false, the step is blocked and can be called again later. |

See [Conditions](conditions.md) for how conditions are written, and [Order and routing](../../concepts/order-and-routing.md) for how these four fields work together.

## What an auto step does

| Field             | Type                                    | Default              | What it does                                                                                                                                                               |
| ----------------- | --------------------------------------- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `uses_service`    | string                                  | None                 | The name of a service from the top-level `services` block to call.                                                                                                         |
| `service_method`  | `fetch`, `create`, `update` or `delete` | `fetch`              | Which method of the adapter is called.                                                                                                                                     |
| `operation`       | string                                  | The step name        | The operation name passed to the adapter.                                                                                                                                  |
| `input_map`       | map                                     | None                 | Builds the step input from run parameters, earlier outputs and the files of `workflow_context`.                                                                            |
| `handler`         | string                                  | None                 | The name of a handler to run.                                                                                                                                              |
| `config`          | map                                     | None                 | Fixed settings passed to the handler, or merged into the adapter settings.                                                                                                 |
| `timeout_seconds` | whole number                            | 3600 on `auto` steps | The longest one attempt may take, in seconds.                                                                                                                              |
| `retry`           | map                                     | None                 | Tries the step again after an error marked as retryable; on an agent step under realm agent or realm listen, a model request that failed for a reason another try can fix. |
| `idempotent`      | true or false                           | false                | States that the step is safe to run again. Needed for `retry.on_timeout` and for `realm run reclaim --all`.                                                                |

See [Input maps, template expressions and filters](input-map-and-templates.md) (with [loops and conditions](input-map-and-templates.md#loops-and-conditions) for `prompt` and `display`) and [Retry and timeouts](retry-and-timeouts.md).

## What an agent step is given and must return

| Field                   | Type                                      | Default     | What it does                                                                                                                                    |
| ----------------------- | ----------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `prompt`                | string, with `{{ … }}` references         | None        | The task, sent with the step when it becomes the next action.                                                                                   |
| `instructions`          | string                                    | None        | Standing instructions for the step, returned by `get_workflow_protocol`.                                                                        |
| `agent_profile`         | string                                    | None        | The name of a profile file whose text is given to the agent.                                                                                    |
| `input_schema`          | JSON Schema                               | None        | On an agent step, the shape the answer must have. On an auto step, the shape the step's input must have.                                        |
| `output_schema`         | JSON Schema                               | None        | Also checks the answer. If both schemas are declared, the answer must fit both, and the loader advises keeping one.                             |
| `structured_output`     | `strict`                                  | None        | Asks the model provider to hold answers to the schema, under `realm agent`.                                                                     |
| `validation_exhaustion` | map                                       | threshold 6 | How many refused answers end the step, and what happens then.                                                                                   |
| `llm_timeout_seconds`   | whole number                              | None        | The longest one model request may take, under `realm agent`.                                                                                    |
| `model`                 | string                                    | None        | The model that answers this step, under `realm agent`.                                                                                          |
| `effort`                | `low`, `medium`, `high`, `xhigh` or `max` | None        | How hard that model is asked to think: `low`, `medium`, `high`, `xhigh` or `max`.                                                               |
| `on_model_failure`      | `fail` or `default`                       | None        | What happens to the step when its model request fails, under `realm agent`: see [Agent-step controls](agent-step-controls.md#on_model_failure). |
| `tools`                 | list of `server:tool`                     | None        | The tools the model may call, under `realm agent`.                                                                                              |
| `max_tool_calls`        | whole number                              | 20          | The most tool calls in one run of the step.                                                                                                     |
| `max_fan_out`           | whole number                              | No limit    | The most `start_run` and `start_run_batch` tool calls.                                                                                          |
| `tool_timeout`          | whole number                              | 30          | The longest one tool call may take, in seconds. Requires `tools`.                                                                               |
| `trace_schema`          | JSON Schema                               | None        | The shape of the trace entries an assistant records for the step.                                                                               |
| `trace_validation_mode` | `warn` or `enforce`                       | `warn`      | Whether a trace that does not fit is reported or refused.                                                                                       |

See [Agent-step controls](agent-step-controls.md) and [JSON Schema blocks](json-schema-blocks.md).

### `model`

The model that answers this step's request when `realm agent` or `realm listen` drives the run. Added after version 0.51.0. A refund workflow, where one step sorts Maria's e-mail and another writes to her:

```yaml
defaults:
  model: claude-sonnet-5-5

steps:
  sort:
    description: Say what the customer asks for.
    execution: agent
    prompt: '{{ run.params.email }}'
    model: claude-haiku-5-5

  write:
    description: Write the answer to the customer.
    execution: agent
    depends_on: [sort]
    prompt: '{{ run.params.email }}'
```

`sort` runs on Haiku 5.5. `write` names no model. It runs on the model given with `--model`, or, when the run was started without one, on Sonnet 5.5, from [`defaults`](top-level-fields.md#defaults). A step's own `model` wins over both.

A value is read in one of three ways:

| Written                                                | Read as                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openai:gpt-6.2`, `anthropic:claude-haiku-5-5`         | That vendor's model. Only these two words before the first colon name a vendor. A run sends data only to the vendors that [whoever runs it lets in](../deployment-manifest.md#vendors): the one it was started with, unless the project's `realm.yaml` says more. A step that names another is refused. |
| `claude-haiku-5-5`, `llama3.2:3b`, `ft:gpt-4.1:org::x` | A model id, for the vendor of the run.                                                                                                                                                                                                                                                                  |
| `local_small` (only letters and underscores)           | A name that the project's `realm.yaml` defines under [`runner.models`](../deployment-manifest.md#models): a model with an address or a key of its own. One it doesn't define is refused when the run starts. For a model on Ollama, write the full id, such as `mistral:latest`.                        |

The value must be written out: an empty one, a vendor with nothing after it, and one with a `{{ … }}` placeholder left in it are refused when the file is loaded. A parameter of a [template](top-level-fields.md#templates) is filled in first.

Loading a file doesn't tell whether the vendor has such a model. `realm agent` and `realm listen` [ask the vendor](../cli/realm-agent.md#what-it-checks-before-the-first-step) before the first step: a model it doesn't have is refused there, and one whose end is announced gets a warning with the day. Realm never puts another model in its place by itself. Whoever runs the workflow can, with a line in the project's [`realm.yaml`](../deployment-manifest.md#models), and the run's record keeps what was replaced.

With [your own provider module](../cli/realm-agent.md#your-own-provider), the module is given the value; whether it uses it, the module says.

Under MCP the assistant's own model does the step; `model` changes nothing there. An assistant that makes a workflow with `create_workflow` can't name one: the field is left out, with a warning.

### `effort`

How hard the step's model is asked to think: `low`, `medium`, `high`, `xhigh` or `max`. Added after version 0.51.0. Sorting Maria's e-mail needs no long thinking; deciding on her money does:

```yaml
steps:
  sort:
    description: Say what the customer asks for.
    execution: agent
    prompt: '{{ run.params.email }}'
    model: claude-haiku-5-5
    effort: low

  decide:
    description: Decide on the refund.
    execution: agent
    depends_on: [sort]
    prompt: '{{ run.params.email }}'
    model: claude-sonnet-5-5
    effort: high
```

Every request of the step asks for it, also the one after a tool and the one after a wrong answer. Without the field Realm asks for nothing, and the model thinks as its vendor decided. [How hard a model thinks](../../guides/realm-agent.md#how-hard-a-model-thinks) says when `low` is enough, and when `xhigh` and `max` are worth it.

The effort belongs to the model it was written for:

| The step's model                                     | What is sent                                                                                                                               |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Is the one it names, or the one all steps share      | The step's `effort`                                                                                                                        |
| Is the shared one, and the step has no `effort`      | The one beside it, in [`defaults`](top-level-fields.md#defaults)                                                                           |
| Was replaced by `realm.yaml` or an option of the run | The `effort` of the [name](../deployment-manifest.md#a-name-with-its-own-address-and-key) that took its place, if it has one; else nothing |

What isn't sent is said when the run starts, and stands on the run's record.

Some models take no effort. Where the step names both, `realm agent` refuses to start: `Step 'sort' asks for effort 'low', and its model claude-haiku-4-5 takes none. Remove the effort, or name another model.` Where the model comes from somewhere else, the step runs without the effort. Realm knows it from Anthropic's answer about the model, and at OpenAI for the models `gpt-3.5…`, `gpt-4…` and `chatgpt-…`; at another address it doesn't judge, and sends the effort.

Other models take an effort, but not every one. Claude Sonnet 4.6, for example, takes `max` and not `xhigh`. Where the step names both, `realm agent` refuses to start: `Step 'decide' asks for effort 'xhigh', and its model claude-sonnet-4-6 takes low, medium, high and max. Write one of these, or name another model.` Where the model comes from somewhere else, the highest it takes below the one asked for is sent, and the start says `Effort xhigh is not sent for decide: claude-sonnet-4-6 doesn't take it. It gets high.` Realm knows this from Anthropic's answer too. OpenAI's answer doesn't say it: the effort is sent, and OpenAI refuses the request if the model doesn't take it.

At `xhigh` and `max` a model can think for many minutes. When neither the step nor the run names a limit, a request of such a step has 3600 seconds in place of 600 (see [`llm_timeout_seconds`](agent-step-controls.md#llm_timeout_seconds)). Anthropic sends these answers in parts, and with more room: as much as the model may write. Realm waits for the last part, and uses nothing of an answer that breaks off before it.

Under MCP the assistant's own model does the step; `effort` changes nothing there, and `create_workflow` leaves it out, with a warning.

## Human gates and display

| Field     | Type                                          | Default | What it does                                                                                                         |
| --------- | --------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------- |
| `trust`   | `auto`, `human_confirmed` or `human_reviewed` | `auto`  | `human_confirmed` and `human_reviewed` make the step stop for a person.                                              |
| `gate`    | map                                           | None    | The choices, message, time limit and reminders of the gate.                                                          |
| `display` | string, with `{{ field }}` references         | None    | How the step's output is shown: `realm agent`'s result line, and the gate's preview on every surface that shows one. |

See [Gates](gates.md).

## What a step remembers for later runs

A step can keep something for later runs of its workflow, under a named key: for example the offer it made, by customer email.

```yaml
remember:
  as: offers # required
  key: { customer_email: context.resources.normalize_email.email } # required
  value: { rung: context.resources.record_offer.rung } # optional
  keep_days: 90 # required
```

| Field                | Type                       | Default  | What it does                                                                                                                                                               |
| -------------------- | -------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `remember`           | map                        | None     | What the step keeps for later runs of its workflow.                                                                                                                        |
| `remember.as`        | name                       | Required | The memory's name.                                                                                                                                                         |
| `remember.key`       | map of names to paths      | Required | One or more named parts, each a path in this run. A part is kept as text, a number as its digits; with a part over 1 KB (1,024 bytes in UTF-8) the step remembers nothing. |
| `remember.value`     | map, in `input_map`'s form | None     | What to keep, in `input_map`'s form. Without it, the step's output is kept.                                                                                                |
| `remember.keep_days` | whole number               | Required | How many days to keep each entry, from 1 to 3650.                                                                                                                          |

`remember` goes on an agent step, or an auto step with `handler` or `uses_service`; the step's own output is `context.resources.<this step>`. A gated step remembers when its question is answered, with the choice. A step that failed, took its default answer or whose question expired remembers nothing. When a key part is missing, empty, null, masked, over 1 KB, or not text or a number, or what it would keep is over 32 KB, the step remembers nothing: its entry says why, and an assistant's `execute_step` reply and `realm run advance` warn. A path that reads a step's failure message is refused, because a memory outlives the run. When the workflow loads, each `key` and `value` path is checked as an `input_map` path is: one that can never be found makes `validate`, `register` and `watch` refuse the file (running it prints a warning), one that may be absent gets a warning, and one into data the workflow declares no shape for is listed as not checked. Steps that remember one memory must use the same key names. A key read straight from an agent step's output gets a warning: see [Take the key from a field the customer can't write](#take-the-key-from-a-field-the-customer-cant-write). The step's entry records what it remembered (`remembered`), with `expires_at`: when it was written plus `keep_days`. A later run reads it back with [`recall`](#what-a-step-looks-up-from-earlier-runs).

A memory belongs to the workflow's `id`. Two projects whose workflows have the same `id` share it in one Realm home, so each can hold the other's customers. Realm warns when a workflow is registered from another folder than the copy it replaces, and when `realm workflow run` or `realm agent --workflow` runs a file with `remember` whose `id` is registered from another folder. Give one of the two another `id`. Added after version 0.50.0.

A name (`as`, and each part of `key`) is letters, digits and underscores, starts with a letter, and is at most 64 characters. See [The run record](../run-record-and-export.md) for the entry's `remembered`.

`get_run_state`'s step view and `realm run inspect` show what each step remembered, under which key and until when, or why it remembered nothing. `realm agent`, `realm workflow run` and `realm run respond` print a line, with the reason, when a step with `remember` succeeds or takes an answer but keeps nothing.

An entry past its `keep_days` is no longer looked up, but Realm deletes nothing by itself: `realm memory list` counts what each workflow has saved, and `realm memory purge --expired --force` deletes what is past its time. To forget one customer, `realm memory forget <workflow>` deletes what is saved under one key. Deleting an entry does not delete the run that saved it. See [`realm memory`](../cli/realm-memory.md). Added after version 0.50.0.

## What a step looks up from earlier runs

A step can look up what earlier runs of its workflow saved with `remember`. Realm runs the step itself: it takes no handler and no service. In this workflow, the assistant sees what a returning customer was offered before it decides:

```yaml
id: support
name: Support
version: 1

params_schema:
  type: object
  required: [customer_email]
  properties:
    customer_email: { type: string }

steps:
  recall_offers:
    description: Look up what this customer was offered before.
    execution: auto
    recall:
      memory: offers # required
      key: { customer_email: run.params.customer_email } # required
      within_days: 90 # required
      limit: 20 # optional
      on_missing_key: fail # optional

  decide:
    description: Decide the discount.
    execution: agent
    depends_on: [recall_offers]
    prompt: |
      Decide a discount for this customer. Earlier offers, newest first:

      {{ context.resources.recall_offers.items }}
    input_schema:
      type: object
      required: [percent]
      properties:
        percent: { type: number }
    remember:
      as: offers
      key: { customer_email: run.params.customer_email }
      keep_days: 365
```

| Field                     | Type                                       | Default  | What it does                                                                                                                                                                                                                             |
| ------------------------- | ------------------------------------------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `recall`                  | map                                        | None     | What the step looks up of what earlier runs of its workflow saved.                                                                                                                                                                       |
| `recall.memory`           | name                                       | Required | The memory's name: the saving step's `remember.as`. A step in this workflow must save it.                                                                                                                                                |
| `recall.key`              | map of names to paths, or a list of 2 to 5 | Required | The saving step's key names, each with a path in this run. A part is read as text, as `remember` keeps it. Or a list of 2 to 5 such keys: what is saved under any of them comes back as one list, and a key that is missing is left out. |
| `recall.within_days`      | whole number                               | Required | How many days to look back, from 1 to 3650.                                                                                                                                                                                              |
| `recall.newest_per`       | name of a saved field                      | None     | The name of one saved field. Of the entries with the same value in it, only the newest comes back. Goes through the newest 500 entries, before `limit`.                                                                                  |
| `recall.limit`            | whole number                               | `20`     | The most entries returned, from 1 to 500. 20 unless set.                                                                                                                                                                                 |
| `recall.on_missing_key`   | `fail` or `empty`                          | `fail`   | What happens when a key part is not there, null or blank; with a list, when every key is missing. `fail`, unless set, stops the step. `empty` returns no entries.                                                                        |
| `recall.reserve`          | map                                        | None     | Goes with one key, not a list. Makes this run the only one that may save under it, until it is done with it or `for_days` have passed. The output then says which run may.                                                               |
| `recall.reserve.for_days` | whole number                               | Required | How many days one run may hold the key, from 1 to 30.                                                                                                                                                                                    |

For a list of keys and `newest_per`, see [Look under two addresses](#look-under-two-addresses-and-only-the-newest-per-ticket).

The step's output is what later steps and prompts read:

| Field           | What it holds                                                                                                                                                                                                                                             |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `memory`, `key` | What was looked up. With a list of keys, `key` is the list of those that were there, each once.                                                                                                                                                           |
| `read_at`       | When it was looked up.                                                                                                                                                                                                                                    |
| `items`         | The entries, newest first. Each has the `run_id`, `workflow_version` and `step` that saved it, `at` (when) and its `value`; `choice`, the answer chosen, when a person was asked; and `supplied_by: agent` when the step that saved it was an agent step. |
| `truncated`     | `true` when more entries matched than `items` holds: past `limit`, past 32 KB, or past the 500 that `newest_per` goes through. An entry left out because `newest_per` found a newer one doesn't count. The newest entry always comes back.                |

An entry saved before the window, past its keep time, or by this same run is left out. An entry whose run was deleted still comes back. When nothing matches, `items` is `[]` and the step succeeds. A key part that is masked, over 1 KB, or not text or a number always stops the step. So does a lookup that fails, or a run store that keeps no memory: neither ever gives an empty list.

`supplied_by: agent` says who the writing step was, not where its words came from: a handler step that saves an AI's text is not marked. Recalled text goes into a prompt like any step's result. A memory is private to its workflow: no other workflow can look it up.

When the workflow loads, the lookup is checked against the rest of the file:

- A step in this workflow must save the memory, and the key names must be the ones it is saved under, in any order. Otherwise the file is refused, and the message gives the names that are used.
- Each `key` path is checked as an `input_map` path is. One that can never be found makes `validate`, `register` and `watch` refuse the file; running it prints a warning. One that may be absent gets a warning, which says whether the step then stops or gives an empty list. In a list of keys, a key that may be absent is normal: it gets no warning when another key is sure to be there.
- A setting the lookup has no use for is refused: `input_map`, `config`, `service_method`, `operation`, `prompt`, `max_tool_calls`, `max_fan_out` and `input_schema`. `instructions` is refused too, unless the step asks a person (`trust: human_confirmed` or `human_reviewed`): there it tells the assistant how to put the question.
- What later steps read from the lookup is checked. A name it doesn't have, such as `itms`, or `reserved` without `reserve`, makes `validate`, `register` and `watch` refuse the file, with the name you probably meant.
- A saved field that no step saves gets a warning, or is refused in an approval question that needs it: see [A misspelled saved field](#a-misspelled-saved-field).
- Looking back further than the memory is kept gets a note: with `within_days: 90` and `keep_days: 30`, nothing older than 30 days is ever found.

To test a workflow that looks something up, give the test what earlier runs saved: see [Test a returning customer](../../guides/test-a-workflow.md#test-a-returning-customer).

### A misspelled saved field

A step saves Maria's `discount`, and the prompt that drafts her next reply reads `discnt`. The AI would never see her offer. `realm workflow validate` names the mistake:

```text
⚠ Step 'draft_reply': prompt reads 'discnt' of 'offers', and no step saves that. Saved here: 'discount', 'ticket_id'. Did you mean 'discount'? When an entry has no 'discnt', the model is sent the placeholder as written. (line 26)
```

The warning, `MEMORY_FIELD_NOT_SAVED`, comes wherever a path reads the field: a prompt, a loop in it, an approval question, `display`, `when`, `input_map`, and the paths of `remember` and `recall`. It comes also when a `| default` follows. It doesn't refuse the file, because an entry saved by an older version of the workflow may still have the field. Two things are refused: a misspelled `newest_per`, and an approval question that needs the field and has no `| default`, since the question would not open.

Realm can say this only when it knows what is saved. It knows when each step that saves the memory either has a `value` map, or is an agent step that saves its whole answer and whose schema takes no other fields (`additionalProperties: false`). When one of them saves a handler's or a service's whole output, or an answer that may hold more, `validate` lists the field as not checked. A field that one of several steps saves counts as saved.

An entry saved before you added a field doesn't have it, and Realm doesn't warn about that. In an approval question, give such a field a `| default`, or the question doesn't open for that customer.

Only the field's own name is checked. What is inside it (`value.order.id`) is listed as not checked, and a field read in a handler's code is not looked at. Added after version 0.50.0.

### Take the key from a field the customer can't write

A customer can write someone else's address in a message. If an agent step reads the address from that message, the lookup finds the other person's entries, and `remember` saves this customer's under the other person. So a key read from an agent step's output gets a warning, `MEMORY_KEY_FROM_AGENT`, on a step with `recall` and on one with `remember`. Take the key from a field of the mail itself, such as its sender address.

The warning looks at the key's own path only. An address that an agent step read and another step passed on is not traced. And Realm can't tell whether a sender address was faked: that is for your mail system to check.

Save only small facts, such as a discount, and never private details. Whatever is saved can come back in the next reply to anyone who writes under that key.

`recall` goes on an auto step of its own, without `handler`, `uses_service` or `remember`. Added after version 0.50.0. An older Realm warns that `recall` is an unknown key and runs the step without looking anything up; a reply over MCP doesn't carry that warning. Its `validate` and `register` refuse the file.

### Look under two addresses, and only the newest per ticket

Maria's order is under maria@home.com, and she writes from maria@work.com. A lookup by the sender's address misses what is saved under the other. And her last ticket went back and forth six times, so six offers from one ticket push her other tickets out of the list.

This workflow looks under both addresses, and shows the assistant only the latest offer of each ticket:

```yaml
id: support-by-order
name: Answer a customer who may write from another address
version: 1

params_schema:
  type: object
  required: [sender, ticket_id, order_number]
  properties:
    sender: { type: string }
    ticket_id: { type: string }
    order_number: { type: string }

services:
  shop:
    adapter: http

steps:
  find_order:
    description: Find the order, and the address it is under.
    execution: auto
    uses_service: shop
    service_method: fetch
    operation: orders
    input_map:
      number: run.params.order_number

  check_offers:
    description: Look up what this customer was offered before.
    execution: auto
    depends_on: [find_order]
    recall:
      memory: offers
      key:
        - { customer_email: run.params.sender }
        - { customer_email: context.resources.find_order.owner_email }
      within_days: 90
      newest_per: ticket_id

  decide:
    description: Decide the discount.
    execution: agent
    depends_on: [check_offers]
    prompt: |
      Decide a discount for this customer. The latest offer of each earlier ticket, newest first:

      {{ context.resources.check_offers.items }}
    input_schema:
      type: object
      additionalProperties: false
      required: [percent]
      properties:
        percent: { type: number }
    remember:
      as: offers
      key: { customer_email: run.params.sender }
      value:
        percent: context.resources.decide.percent
        ticket_id: run.params.ticket_id
      keep_days: 365
```

**The keys.** Every key uses the names the memory is saved under. The entries of all of them come back as one list, newest first. When she writes from the address her order is under, both keys are the same one, and each entry comes back once.

- A key that is missing is left out: when the shop finds no order, the lookup uses the sender's address alone, and `key` in the output shows only that one. A missing key never matches anything. `on_missing_key` decides only when every key is missing.
- A key that can't be used (masked, over 1 KB, or not text or a number) stops the step, even when another key is good.

**The newest per ticket.** `newest_per` names one field of what was saved, without a dot. The values `7` and `"7"` are the same ticket. An entry without the field, or whose field is empty or not text or a number, is always kept.

Realm first takes the newest 500 entries under all the keys, then keeps the newest of each ticket, then applies `limit`. So `limit: 2` gives two tickets, not two rounds of one.

A list of keys doesn't go with `reserve`, which holds one key. Reserve the key the memory is saved under, and look up the others in a second step without `reserve`.

### Show the AI only the approved offers

When the step that saves the offer asks a person first, it saves a "no" as well as a yes, and each entry has the answer in `choice`. A loop in the prompt shows only the approved ones:

```yaml
prompt: |
  Offers this customer was approved for, newest first:
  {% for o in context.resources.check_offers.items | where: "choice", "approve" %}
  - {{ o.value.percent }}% on {{ o.at }}
  {% endfor %}
```

- It chooses among what the lookup returned. When a customer has many entries, raise `limit`.
- An entry nobody was asked about has no `choice`, so it is left out too. If some offers go out without asking, filter on a field you save yourself: `where: "value.status", "sent"`.
- With `newest_per`, it sees only the latest entry of each ticket. A ticket whose last answer was "no" is then not shown, even when an earlier offer on it was approved.

You often don't need the filter: let the step that sends the offer save it. A "no" is then never saved.

### Make one offer when two runs overlap

Maria writes to support. The run drafts her a 20% offer and waits for your approval. An hour later she writes again. The first offer isn't sent yet, so the lookup finds nothing, and the second run asks you to approve another one.

With `reserve`, the second run is told at once that an offer is waiting, and answers her without one:

```yaml
id: support-offers
name: Answer a customer, with one offer at most
version: 1

params_schema:
  type: object
  required: [sender, message]
  properties:
    sender: { type: string }
    message: { type: string }

services:
  mail:
    adapter: http

steps:
  check_offers:
    description: Is this customer's offer free, waiting or made?
    execution: auto
    recall:
      memory: offers
      key: { customer_email: run.params.sender }
      within_days: 90
      reserve: { for_days: 3 }

  draft_offer:
    description: Draft a reply with a discount, for a person to approve.
    execution: agent
    depends_on: [check_offers]
    when: check_offers.reserved == true
    prompt: |
      Offer this customer a discount. Their message:

      {{ run.params.message }}
    input_schema:
      type: object
      additionalProperties: false
      required: [percent, reply]
      properties:
        percent: { type: number }
        reply: { type: string }
    trust: human_confirmed
    gate:
      choices: [approve, reject]

  send_offer:
    description: Send the offer, and remember it.
    execution: auto
    depends_on: [draft_offer]
    when: draft_offer.choice == 'approve'
    uses_service: mail
    service_method: create
    operation: messages
    input_map:
      to: run.params.sender
      text: context.resources.draft_offer.reply
    remember:
      as: offers
      key: { customer_email: run.params.sender }
      value: { percent: context.resources.draft_offer.percent }
      keep_days: 365

  reply_without_offer:
    description: Write a reply that makes no offer.
    execution: agent
    depends_on: [check_offers]
    when: check_offers.reserved == false
    prompt: |
      Answer this customer without a new offer. Their message:

      {{ run.params.message }}
    input_schema:
      type: object
      additionalProperties: false
      required: [reply]
      properties:
        reply: { type: string }
```

`check_offers` looks for an earlier offer and, if there is none, reserves the right to make one, in one move: of two runs that ask at the same moment, one gets it. It never waits. Its output has the fields of any lookup, and these:

| `state`    | `reserved` | What it means                                                                                                                                      |
| ---------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reserved` | `true`     | The offer is this run's to make.                                                                                                                   |
| `waiting`  | `false`    | Another run has reserved it and hasn't saved it. `holder` gives its `run_id`, and from when (`since`) to when at the latest (`until`) it holds it. |
| `made`     | `false`    | An earlier run saved one in the last `within_days` days. It is in `items`.                                                                         |

Just before `send_offer` calls the mail service, Realm asks once more. If you approve the first offer after the three days, and another run has made one by then, the service is not called. The step fails at once, without a retry, with [`STATE_MEMORY_HELD`](../error-codes.md), and names that run:

```text
Step 'send_offer' was not started: run 0b7c5a52-6f0e-4b0f-9d53-2f6f3c1c9d11 already saved 'offers' for this key at 2026-03-05T09:00:00.000Z.
```

The run then goes on or ends as it does after any failed step.

What frees the offer for another run:

- `send_offer` can no longer run: you answered "no", or a step before it failed.
- The run ended, or was abandoned, before the send.
- `for_days` have passed since the lookup, or since the send began.
- You ran `realm memory forget` for this customer. It deletes the reservation too.
- The step's handler answered `abort` the first time it was called. So on a step like this, `abort` must mean "nothing was sent".

A send that fails does not free it: the mail may have left all the same. The offer stays reserved until the limit.

What you can do:

- **See who has it.** `realm run inspect` on the second run names it in the output of `check_offers`, and `realm run export` gives its times too.
- **Free it before the send.** Answer the first run's question "no". If it has no open question, use `realm run abandon`.
- **Send again after a failed send.** `realm run resume <run-id> --from send_offer`, then `realm run advance <run-id>`. Otherwise the limit frees it.

What it doesn't do:

- It guards one step: the step that sends must be the step that saves. A workflow that sends in one step and saves in the next can still send twice.
- After the limit, you can still be asked about an offer that can no longer go out.
- It can't see a mail service that sends one message twice, or one person who writes from two addresses.
- Without a sender address no offer goes out: the lookup stops, and so does the send.
- A step after both branches needs `trigger_rule: none_failed`. One of the two is always skipped, so by default that step would be skipped too.

When the workflow loads, every command refuses a file in which a second offer could slip through, and the message says what to change:

- The step that saves the memory asks a person itself. A "no" would then be saved too.
- An agent step saves it. The agent could act before Realm checks.
- The memory is saved under another path than it is reserved under. `Maria@shop.com` from one and `maria@shop.com` from the other are two keys.
- `reserve` is used with `on_missing_key: empty`, or two steps reserve the same memory.

To test each branch, see [Test a returning customer](../../guides/test-a-workflow.md#test-a-returning-customer).

## Guards

| Field           | Type                             | Default             | What it does                                        |
| --------------- | -------------------------------- | ------------------- | --------------------------------------------------- |
| `abort_unless`  | condition, or list of conditions | Required on a guard | The run is aborted if any condition is false.       |
| `abort_message` | string                           | None                | The message recorded when the guard aborts the run. |

A guard is never called by name. It is decided inside the write that makes it ready: a step that finishes, an answer to a gate, or a gate whose time runs out. The reply to that call says what the guard did. See [The reply](../mcp/tools.md#the-reply).

A guard that is already ready when a run is created is decided by `start_run`, in the call that creates the run. One that is ready some other way — a run created by `start_run_batch` or by a program, or opened again by `realm run resume` at a failed guard — is decided by the run's next such write or by `advance_run` (`realm run advance`), which the run's `next_actions` then names. Until then the run carries the finding [`guard_awaiting_settlement`](../mcp/run-state-and-health.md#the-findings). Deciding a guard in `start_run` and in `advance_run` was added after version 0.46.0.

If a condition refers to a value that does not exist, the run fails, and is not recorded as aborted. The same holds for a guard whose `when` or `abort_unless` cannot be evaluated at all: the guard is recorded as failed, and the write that made it ready still succeeds.

## Finalizers

| Field        | Type                                                                                    | Default                 | What it does                           |
| ------------ | --------------------------------------------------------------------------------------- | ----------------------- | -------------------------------------- |
| `on_outcome` | `complete`, `fail`, `abort`, `always`, `completed_with_failed_steps`, or a list of them | Required on a finalizer | The endings after which the step runs. |

A finalizer needs a `handler`. See [Handle failure](../../guides/handle-failure.md#clean-up-when-a-run-ends).

## Fields that are required

Every step needs `description` and `execution`. A guard needs `abort_unless`. A finalizer needs `handler` and `on_outcome`. The loader names what is missing:

```text
Invalid workflow: Step 'a': missing required field 'description' (step at line 5)
Invalid workflow: Step 'a': invalid execution value 'manual'; must be 'auto', 'agent', 'guard', or 'finalizer' (step at line 5)
Invalid workflow: Step 'g': execution: guard requires 'abort_unless' (step at line 8)
Invalid workflow: Step 'f': execution: finalizer requires 'on_outcome' (step at line 8)
Invalid workflow: Step 'f': execution: finalizer requires 'handler' (handler-only in v1) (step at line 8)
```

## Any other field

A field that is not in the table makes `realm workflow validate` and `realm workflow register` fail:

```text
⚠ step 'a': unknown key 'colour' (line 8) — ignored (not a recognized step field).
Invalid: 1 warning, 1 escalated to an error by policy: UNKNOWN_STEP_KEY 'colour'
```

Fields that start with `x-` are for the top of the file only. On a step they are refused too.

## A field on the wrong kind of step

A `no` in the first table is a refusal that says why. For example, `timeout_seconds` on an agent step:

```text
Invalid workflow: Step 's': 'timeout_seconds' is not valid on execution: agent steps — the engine never enforces it there (agent dispatch is never wrapped in a timeout), so the step would LOOK time-bounded while nothing enforced the bound. In realm's own drive the model request is bounded by 'llm_timeout_seconds' (or --llm-timeout) and tool calls by 'tool_timeout'. (line 21)
```

A `–` is accepted. Where the loader can tell that the field will do nothing, it says so and still accepts the file. For example, `retry` on a guard step:

```text
⚠ Step 's': 'retry' is inert on execution: 'guard' steps — a guard's evaluation never traverses the dispatch path (its conditions are evaluated inline, with no dispatcher and no retry read), so this block can never mint a second attempt here.
```

## A file that uses every field

This file uses the 39 fields that a step itself can carry; `use_template` is shown in [Top-level fields](top-level-fields.md#templates). The file was validated, registered and run to completion.

```yaml
id: every-step-field
name: Every step field
version: 1
extensions: ./registry.mjs

params_schema:
  type: object
  additionalProperties: false
  required: [path]
  properties:
    path:
      type: string

services:
  files:
    adapter: filesystem
    trust: engine_delivered

mcp_servers:
  - id: notes
    transport: stdio
    command: npx
    args: ['-y', '@modelcontextprotocol/server-filesystem', './notes']

steps:
  read_note:
    description: Read the note from disk.
    execution: auto
    uses_service: files
    service_method: fetch
    operation: read
    input_map:
      path: run.params.path
    timeout_seconds: 10
    idempotent: true
    retry:
      max_attempts: 2
      backoff: fixed
      base_delay_ms: 100

  not_empty:
    description: Stop if the note is empty.
    execution: guard
    depends_on: [read_note]
    abort_unless: "read_note.content != ''"
    abort_message: The note is empty.

  earlier:
    description: Look up earlier summaries of this note.
    execution: auto
    depends_on: [not_empty]
    recall:
      memory: published
      key: { note: run.params.path }
      within_days: 30

  summarise:
    description: Summarise the note in one sentence.
    execution: agent
    depends_on: [not_empty, earlier]
    agent_profile: editor
    instructions: Use British spelling.
    prompt: |
      Summarise this note in one sentence:

      {{ context.resources.read_note.content }}

      Summaries published before:

      {{ context.resources.earlier.items }}
    display: 'Summary: {{ summary }}'
    tools:
      - notes:read_text_file
    max_tool_calls: 3
    max_fan_out: 1
    tool_timeout: 10
    model: claude-haiku-5-5
    llm_timeout_seconds: 60
    on_model_failure: fail
    structured_output: strict
    validation_exhaustion:
      threshold: 3
    input_schema:
      type: object
      additionalProperties: false
      required: [summary]
      properties:
        summary:
          type: string
    output_schema:
      type: object
      additionalProperties: false
      required: [summary]
      properties:
        summary:
          type: string
    trace_schema:
      type: object
    trace_validation_mode: warn

  approve:
    description: A person decides whether the summary is published.
    execution: auto
    depends_on: [summarise]
    preconditions: ["summarise.summary != ''"]
    trust: human_confirmed
    gate:
      choices: [publish, discard]
      message: 'Publish this summary? {{ context.resources.summarise.summary }}'

  publish:
    description: Publish the summary.
    execution: auto
    depends_on: [approve]
    when: "approve.choice == 'publish'"
    trigger_rule: all_success
    handler: publish_note
    config:
      channel: news
    remember:
      as: published
      key: { note: run.params.path }
      value: { summary: context.resources.summarise.summary }
      keep_days: 30

  tidy:
    description: Remove temporary files, however the run ended.
    execution: finalizer
    handler: tidy_up
    on_outcome: always
```

`realm workflow validate ./` prints two advisories, then:

```text
Valid: every-step-field v1 (7 steps)
Not checked: 1 template reference(s) on data the workflow declares no shape for, or a context entry only a file adds: summarise.prompt: context.resources.read_note.content
Extensions: ./registry.mjs (adapters: 0, handlers: 2, processors: 0)
ℹ Step 'summarise': structured_output caveat — this step declares tools — strict applies to tool-call arguments here, not to the step output; tool schemas are third-party and are assessed per tool at runtime (a tool whose schema is not strict-compatible simply rides unconstrained), and this step output stays post-hoc validated by realm
cache: summarise — uses tools: each tool's definition comes from its MCP server at run time, so the request cannot be measured before a run: not judged
anthropic: when realm agent or realm listen drives a step, realm marks its fixed part for caching, and on steps with tools the conversation at each turn, unless --prompt-cache turns it off; below the model's minimum nothing is cached, silently
openai: on OpenAI's own address realm sends a cache key and, for GPT-5.6 and later, marks the fixed instructions and the stable start of the prompt of each step without tools for 30 minutes, unless --prompt-cache turns it off; otherwise the provider's own rules decide — see https://developers.openai.com/api/docs/guides/prompt-caching (as of 2026-10-16)
anthropic: the cache is kept per workspace (per organization on Bedrock and Google Cloud), as Anthropic's page said on 2026-10-09: drives from different workspaces each pay the write
```

The two advisories are about choices this example makes in order to show every field: `idempotent` beside a finalizer, and both schemas on one step.
