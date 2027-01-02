# `realm workflow`

<!-- description: Reference for the realm workflow subcommands, which work on workflow files and registered workflows: their arguments, flags, output and exit codes. -->

`realm workflow` has eight subcommands that work on workflow files and on the workflows registered in the Realm home's store. This page gives the arguments, flags, output and exit code of each. Every output shown came from a run of the command.

| Subcommand              | What it does                                           |
| ----------------------- | ------------------------------------------------------ |
| [`init`](#init)         | Creates a folder with a starting workflow.             |
| [`schema`](#schema)     | Prints the JSON Schema of `workflow.yaml`.             |
| [`validate`](#validate) | Checks a workflow file, or a registered copy.          |
| [`register`](#register) | Checks a workflow file and stores it.                  |
| [`watch`](#watch)       | Registers a workflow again each time its file changes. |
| [`list`](#list)         | Lists the registered workflows.                        |
| [`run`](#run)           | Runs a workflow by hand in a terminal.                 |
| [`test`](#test)         | Runs a workflow's fixture tests.                       |

Wherever a subcommand takes a `<path>`, it is the folder that holds `workflow.yaml`, or the file itself.

## `init`

```text
realm workflow init <name>
```

Creates a folder called `<name>` with six files. Inside a project — when a folder above it holds a `package.json` or a `.git` — it writes four: Realm reads `realm.yaml` only from the project's top folder ([Deployment manifest](../deployment-manifest.md#where-realm-looks-for-it)), so `init` leaves `realm.yaml` and `.env.example` out of the new folder and names the project's folder.

`workflow.yaml` opens with a comment line that names the schema of the installed version of Realm — `# yaml-language-server: $schema=https://raw.githubusercontent.com/sensigo-hq/realm/v<version>/docs/reference/workflow/workflow.schema.json` — so an editor that reads `yaml-language-server` lines (VS Code with the YAML extension, among others) checks the file and describes each field as you write it. The line resolves once that version is released (a development build's line names a version that has no tag); `realm workflow schema` prints the same schema at any time.

```bash
realm workflow init invoice-check
```

```text
Created: invoice-check/
  workflow.yaml
  schema.json
  .env.example
  README.md
  registry.sample.js
  realm.yaml

Next: realm workflow validate ./invoice-check/
```

Inside the project `/srv/shop`, which holds a `package.json`:

```text
Created: invoice-check/
  workflow.yaml
  schema.json
  README.md
  registry.sample.js

invoice-check/ is inside the project '/srv/shop', which holds a package.json or a .git.
Realm reads realm.yaml only from that folder, so it and .env.example were not written here.
The project has no realm.yaml yet: add one there when a workflow needs settings — how an adapter, handler or processor is built, its secrets, or a gate notifier.

Next: realm workflow validate ./invoice-check/
```

When the project already has a `realm.yaml`, the last of those lines reads `The project's realm.yaml applies to this workflow.`

**Exit code:** 0, or 1 if the folder already exists: `Directory already exists: …/invoice-check`.

## `schema`

```text
realm workflow schema
```

Prints the JSON Schema of `workflow.yaml` for the installed version of Realm — the same document as `docs/reference/workflow/workflow.schema.json` at that version's tag, byte for byte, so a check that runs where the repository is not, or an editor that cannot fetch the line `init` writes, has the right schema: `realm workflow schema > workflow.schema.json`. Over MCP, `get_workflow_schema` returns it, whole or one part at a time ([MCP tools](../mcp/tools.md#get_workflow_schema)).

**Exit code:** 0.

## `validate`

```text
realm workflow validate <path> [flags]
realm workflow validate --registered <id> [flags]
```

Checks a workflow and prints the result. It stores no workflow; with `--registered` it records its verdict beside the copy, so `list` can show it (the `CHECKED` column), and nothing else about the copy or its runs changes. With a path it checks the file; with `--registered` it checks the stored copy of a registered workflow against the rules of the installed version.

| Flag                         | What it does                                                                                                                                        |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--registered <id>`          | Checks the registered copy of workflow `<id>`. Cannot be combined with a path.                                                                      |
| `--strict`                   | Exits with 1 if there is any warning, [a run that is refused](#when-every-run-would-be-refused) included.                                           |
| `--explain`                  | Prints one line for each step about `structured_output: strict`, in place of one summary line.                                                      |
| `--json`                     | Prints the result as one JSON object and nothing else.                                                                                              |
| `--extensions-module <path>` | Loads this code file in place of the files named by the workflow's `extensions`.                                                                    |
| `--provider <name>`          | Describes only that provider's request, `anthropic` or `openai`, in the [cache lines](#the-cache-lines).                                            |
| `--model <id>`               | The model of the steps that name none. Needs `--provider`. Its minimum is read from your [economics file](../cache-economics.md#the-cache-minimum). |
| `--floor <tokens>`           | A minimum of your own to judge each agent step against, in tokens.                                                                                  |
| `--ratio <chars-per-token>`  | Your own count of characters per token, in place of the estimate's range.                                                                           |

The warning that the `@sensigo/realm` your code imports is another version than the command's ([`REALM_RELEASE_LINE_MISMATCH`](../workflow/loader-diagnostics.md#warning-codes)) counts as a warning for `--strict`. This was added in 0.46.0.

```bash
realm workflow validate invoice-check
```

```text
Valid: invoice-check v1 (2 steps)
ℹ 1 step ready for structured_output: strict — run 'realm workflow validate --explain' for detail (REALM_NO_NUDGE=1 to silence).
cache: step_one — anthropic 588 chars ≈ 338–765 tokens, with Anthropic's tool text · openai 304 chars ≈ 61–122 tokens (estimates: 2.5–5 chars/token, with margin)
anthropic: when realm agent or realm listen drives a step, realm marks its fixed part for caching, and on steps with tools the conversation at each turn, unless --prompt-cache turns it off; below the model's minimum nothing is cached, silently
openai: on OpenAI's own address realm sends a cache key and, for GPT-5.6 and later, marks the fixed instructions and the stable start of the prompt of each step without tools for 30 minutes, unless --prompt-cache turns it off; otherwise the provider's own rules decide — see https://developers.openai.com/api/docs/guides/prompt-caching (as of 2026-10-16)
anthropic: the cache is kept per workspace (per organization on Bedrock and Google Cloud), as Anthropic's page said on 2026-10-09: drives from different workspaces each pay the write
```

See [What the loader refuses and warns about](../workflow/loader-diagnostics.md) for every form the output takes, and for the JSON fields.

With `--registered`, after the verdict: `Recorded for this copy: passes realm 0.52.0's rules.` — or `fails realm 0.52.0's rules (N findings above); it keeps running as registered until you register it again.` The record is what `list` shows. A copy that never recorded a source folder (one `create_workflow` made) is recorded with the checks that cannot run for it named: `Recorded for this copy: passes realm 0.52.0's rules (2 checks cannot run for this copy).` When a check did not run because a recorded folder is gone, the extensions could not be loaded, or `--extensions-module` replaced them, nothing is recorded and `Not recorded for this copy: <reason>.` says so; when the store cannot take the record, `Could not record this check beside the copy: <reason>. Nothing else changes.` goes to standard error. The exit code is the verdict's in every case. `--json` carries `check` (`realm`, `verdict`, `findings`, `not_run`, `checked_at`) or `check: null` with `check_skipped` (`path_gone`, `extensions_failed`, `extensions_overridden` or `store_error`). A copy the command cannot read (class `legacy`, `newer` or `parse` — a damaged copy) has no verdict and prints neither key, as today. Added after version 0.51.0.

**Exit code:** 0 if the workflow is accepted; 1 if it is refused, if `--strict` was given and there was a warning, or if neither a path nor `--registered` was given:

```text
Error: provide a workflow path, or --registered <id> to audit a stored definition.
```

### When every run would be refused

A step says `model: sonnet`, and nobody defined `sonnet` in the project's [`realm.yaml`](../deployment-manifest.md#which-models-the-steps-use). The file is a good workflow, but no run of it can start in this project. `validate`, `register` and `watch` say so:

```text
⚠ realm agent will refuse every run in this project: Step 'sort': 'sonnet' is not read as a model id, because a value of only letters and underscores is a name, and no such name is defined. Write the full id, for example 'sonnet:latest' for a model on Ollama.
```

- One line for each reason: a name nobody defined, a vendor that `runner.vendors` leaves out, an OpenAI model that Realm knows takes no `effort` or can't call tools (`openai:gpt-4.1`, `openai:o1`), or two steps that ask for two vendors when nothing lets both in. The sentence is the one `realm agent` refuses the run with.
- It says only what is certain without knowing your API keys. A missing key is never named here.
- The file stays valid, and the exit code stays 0, because the same file can be good in another project. With `--strict` it counts as a warning: `validate` exits with 1, and `register` stores nothing.
- With `--registered`, the project is the one the copy was registered from.

`--json` has the same sentences in `runs_refused`. Added after version 0.51.0.

`validate` also says when a line under [`runner.steps`](../deployment-manifest.md#steps) of `realm.yaml` is for a step that this workflow doesn't have, or that asks no model:

```text
ℹ realm.yaml: runner.steps.refund.anwser is not used: this workflow has no step 'anwser'. Did you mean 'answer'?
```

It is no warning, so `--strict` doesn't count it: after a step was renamed, a run that began before still needs the old line. It is not in `--json`. Added after version 0.51.0.

### The cache lines

An agent step sends the same text ahead of its input on every call: its profile, Realm's instructions, its schema and the start of its prompt, up to the prompt's first placeholder whose value can differ between runs (the prompt's start added after version 0.48.0). A provider can cache that fixed part, but not when it is shorter than the model's minimum, and then it says nothing. `validate`, `register` and `watch` print one `cache:` line for each agent step: the size of its fixed part, the other steps that share it (none for a step below the minimum, except a `structured_output: strict` step on OpenAI with a model that is not an `o1` model), and, when a minimum is known, whether the step can be cached at all. No model is called, and no key is read. An `o1` model, on this page, is a model whose name is `o1` or starts with `o1-`, in any case (`o1`, `o1-mini`); `o1mini` and `openai/o1` are not. Realm looks only at the name: the one you give `--model`, or the one the workflow names. These lines were added after version 0.48.0. A loop or a condition of Realm's in the prompt ends that start too, at the line it begins on (added after version 0.50.0).

The lines below come from the examples in the Realm repository. With no flag, `realm workflow validate examples/01-code-reviewer` gives the size of the request each provider is sent:

```text
cache: review_changes — anthropic 1,655 chars ≈ 551–1,193 tokens, with Anthropic's tool text · openai 1,160 chars ≈ 232–465 tokens (estimates: 2.5–5 chars/token, with margin)
```

**How the estimate is made.** Realm has no tokenizer, so the tokens are a range. Realm's own text is counted at 2.5 to 5 characters a token, measured on English text. Text in other scripts counts up to one token a character, an approximation: for such text, pass `--ratio` from your own count. On Anthropic, a step with a schema is sent Realm's tool, and Anthropic adds text of its own to such a request: 220 to 530 tokens, set from measurements on claude-sonnet-4-6 and claude-sonnet-5-5 on 2026-10-27, with margin. The line says `with Anthropic's tool text` where it adds them.

**A minimum.** `--floor <tokens>` tests a minimum of your own. With `--provider` and `--model`, the minimum is the one your [economics file](../cache-economics.md#the-cache-minimum) states for the model; a model that the workflow names has its own (below). When both give one, `--floor` decides. The line names both only when the numbers differ, as in `(1,000, your --floor; your economics file says 512)`; when they are the same, it names only `--floor`. `cannot cache on it` and `long enough to cache` speak for the model only when the minimum is the economics file's; a minimum given by `--floor` reads `at that minimum`. Each provider's size is then followed by its verdict, here with `--floor 1000`:

```text
cache: review_changes — anthropic 1,655 chars ≈ 551–1,193 tokens, with Anthropic's tool text — near the floor (1,000, your --floor) · openai 1,160 chars ≈ 232–465 tokens — below the floor (1,000, your --floor): this step cannot cache at that minimum
```

A verdict is given only when the whole range is on one side of the minimum. A range that holds the minimum reads `near`, and is not judged. At a 512-token minimum, an Anthropic step with a schema never reads `below`: the high end of Anthropic's tool text alone reaches 530. The verdicts with `--provider`, from examples 01, 04 and 03:

```text
cache: review_changes — 1,655 chars ≈ 551–1,193 tokens, with Anthropic's tool text (estimate) — below the floor for claude-sonnet-4-6 (2,048, your economics file): this step cannot cache on it
cache: tag_content — 978 chars ≈ 416–921 tokens, with Anthropic's tool text (estimate) — near the floor for claude-sonnet-5-5 (512, your economics file): not judged from an estimate; --ratio <chars-per-token> narrows it
cache: analyze_cause — 2,251 chars ≈ 671–1,434 tokens, with Anthropic's tool text (estimate) — above the floor (512, your --floor): long enough to cache at that minimum when the drive asks for caching
cache: analyze_cause — 1,587 chars ≈ 318–638 tokens (estimate) — above the floor (200, your --floor): within the provider's own rules (realm marks it on GPT-5.6 and later, at OpenAI's own address)
```

On OpenAI, except with an `o1` model, a step with `structured_output: strict` and a schema is sent the schema in `response_format`. OpenAI's own text for it is not counted, so a `below` verdict there ends `; by realm's bytes — OpenAI's own schema text is not counted`. An `o1` model is sent no `response_format`: its system text goes in the user message and its schema is part of the text Realm counts, so a `below` verdict for it does not end that way.

**A workflow that names its models.** Each step is judged by its own model: the one it names, else `--model`, else [`defaults.model`](../workflow/top-level-fields.md#defaults). A refund workflow sorts its e-mails on Haiku 4.5 and answers them on Sonnet 5.5, with the same profile. With `--provider anthropic` and no `--model`, its fixed part is too short for the one and long enough for the other:

```text
cache: sort — 6,157 chars ≈ 1,232–2,463 tokens (estimate) (no schema: realm sends no tool) — below the floor for claude-haiku-4-5 (4,096, your economics file): this step cannot cache on it
cache: write — 6,157 chars ≈ 1,232–2,463 tokens (estimate) (no schema: realm sends no tool) — above the floor for claude-sonnet-5-5 (512, your economics file): long enough to cache when the drive asks for caching
```

A value that names its vendor, such as `openai:gpt-6.2`, is judged for that vendor alone, without `--provider` too. For one that doesn't, Realm guesses no vendor: without `--provider` the line gives both sizes and no minimum. In `--json`, `model` and `floor` at the top stay what the flags say, and each step has a `model` and, where there is one, a `floor` of its own. Added after version 0.51.0; up to then `--model` stood for every step.

**A model that `realm.yaml` swaps.** Each step is judged by the model it is really sent to. When your project's [`realm.yaml`](../deployment-manifest.md#which-models-the-steps-use) puts another model in the place of the workflow's, or gives a name its model, the line says so at its end. With the line `claude-sonnet-4-6: openai:gpt-6.1`:

```text
cache: answer — 166 chars ≈ 34–67 tokens (estimate) — below the floor for gpt-6.1 (1,024, your economics file): this step cannot cache on it — realm.yaml puts gpt-6.1 in the place of claude-sonnet-4-6
```

In `--json`, such a step also has `replaced`, the model it had in the workflow. Added after version 0.51.0.

**Your own count.** `--ratio <chars-per-token>` takes your own count: the step's characters as the line prints them, divided by the input tokens the provider counted for one request of the step with a one-character message, tools included. The range is then that count ±15%, and no tool text is added, because your count holds it:

```text
cache: review_changes — 1,655 chars ≈ 360–486 tokens (estimate: 4 chars/token ±15%, your --ratio) — the floor was not judged: no --model named
```

**No verdict.** When no minimum is known, the line says why:

| The line ends                                                                                                  | When                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `the floor was not judged: no --model named`                                                                   | `--provider` is given, with no `--floor`, and neither `--model` nor the workflow names a model for the step.                                                                                                                             |
| `no economics file named in realm.yaml (runner.cache.economics); --floor tests a minimum`                      | The step's model and its vendor are known, and `realm.yaml` names no economics file.                                                                                                                                                     |
| `economics unreachable: <reason>`, `your economics file: <reason>`                                             | The economics file cannot be read, or does not parse.                                                                                                                                                                                    |
| `no entry for <model> in your economics file`                                                                  | The economics file has no entry for the model.                                                                                                                                                                                           |
| `no minimum stated for <model> in your economics file`                                                         | The model's entry has no `min_cacheable_tokens`.                                                                                                                                                                                         |
| `economics not checked (no project folder to read it from)`                                                    | `--registered`, the step's model and its vendor are known, and the copy records no project folder, or the one it records is gone. The reason is on the line above the cache lines that starts `1 check not run:` or `N checks not run:`. |
| `profile text not stored in the registered copy: sizes not computed — register the workflow again to store it` | `--registered`, the step names a profile, and the registered copy holds no text for it.                                                                                                                                                  |

`profile text not stored in the registered copy` means the registered copy holds no text for the step's profile, so the step is not sized. What to do: register again from the workflow's folder, with `realm workflow register <path>`.

With `--registered`, the sizes come from the profile text stored in the copy, not from the profile files now in the workflow's folder. After you edit a profile, register again to update the copy. When a profile file in the folder differs from the copy's text, `validate --registered` prints one line after the cache lines, naming each such profile once:

```text
ℹ profile text in the folder differs from the registered copy for: p — register again to update the copy
```

A difference in line endings counts. The line is not in `--json`, `REALM_NO_NUDGE=1` leaves it out, and it changes neither the exit code nor `--strict`. The loader's checks run on the registered copy's workflow, not on the `workflow.yaml` now in the folder; the profile files are read from the workflow's folder. The project's folder is read for `realm.yaml` (the project-extension check) and, when a step's model and its vendor are known, for the economics file it names.

A step that calls tools is not judged: each tool's definition comes from its MCP server when the step runs, so its request cannot be measured before a run:

```text
cache: fetch_pr — uses tools: each tool's definition comes from its MCP server at run time, so the request cannot be measured before a run: not judged
```

**Steps that share a fixed part.** The line names the other steps whose fixed part is the same as this step's: `shares its whole fixed part with …`. On Anthropic nothing else is named: Anthropic writes its cache entry at the block Realm marks, and a read needs every character up to it, so two steps that part earlier share no entry. Two steps on different models share nothing either, so neither names the other (added after version 0.51.0). On OpenAI nothing else is named either: Realm sends the profile, Realm's instructions and the schema in one system message, and on gpt-5.6-luna a start two steps shared inside that message was not read (Realm's own check, 2026-10-28). A step below the minimum names no sharing, because it cannot cache whatever it shares; on OpenAI with `structured_output: strict` and a model that is not an `o1` model, where the provider's own schema text is not counted, the clause stays. The clause comes back with a lower floor or a longer fixed part. Two steps that differ only in `structured_output: strict`, one strict and one not, are not named to each other: a strict step sends a different fixed part. With an `o1` model on OpenAI they are named, unless a floor puts them below the minimum: an `o1` model is sent the same fixed part for a strict step and a plain one. Two identical strict steps still name each other, on both providers, unless a floor puts them below the minimum on Anthropic or with an `o1` model; two strict steps with different schemas name nothing. A list of more than six steps names five and ends `and N more`. When the two providers would not name the same steps, each provider that names any starts its part with its own name, once, as in `— openai: shares its whole fixed part with strict_b`; a provider that names none is left out, and with `--provider` there is one layout and no label. The start of each step's prompt is part of the fixed part, so two steps whose prompts start differently share no whole fixed part (added after version 0.48.0). Example 05's two review steps send the same profile and schema but start their prompts differently, so, with `--provider anthropic`, neither names the other:

```text
cache: review_security — 1,867 chars ≈ 594–1,278 tokens, with Anthropic's tool text (estimate) — the floor was not judged: no --model named
```

Anthropic's page says (2026-10-28) that "a cache entry only becomes available after the first response starts", and advises waiting for the first response before sending parallel requests that need hits. On Anthropic, two steps that share a fixed part read each other's entry only if the second request is sent after the first response has started. One `realm agent` drive takes the ready steps one after the other, so it sends these two in turn, the second after the first response. Runs started together (for example by `realm listen`) each have their own drive, and each sends its own steps in turn. But the runs overlap: the first step of two such runs goes out at the same moment, and neither request reads the entry the other is still writing. A host that sends the two steps itself can send them together.

After the step lines come the lines that hold for each provider, once. A provider's lines print when a step line shows a size for that provider, or when a step calls tools and that provider is in scope (both, or the one `--provider` names):

```text
anthropic: when realm agent or realm listen drives a step, realm marks its fixed part for caching, and on steps with tools the conversation at each turn, unless --prompt-cache turns it off; below the model's minimum nothing is cached, silently
openai: on OpenAI's own address realm sends a cache key and, for GPT-5.6 and later, marks the fixed instructions and the stable start of the prompt of each step without tools for 30 minutes, unless --prompt-cache turns it off; otherwise the provider's own rules decide — see https://developers.openai.com/api/docs/guides/prompt-caching (as of 2026-10-16)
anthropic: the cache is kept per workspace (per organization on Bedrock and Google Cloud), as Anthropic's page said on 2026-10-09: drives from different workspaces each pay the write
```

**Words on the provider lines.** _The drive_ is one `realm agent` driving one run, whether you start it or `realm listen` starts it for a run; its `--prompt-cache` flag sets what Anthropic is asked to cache, and whether OpenAI receives a cache key: with `--provider openai`, Realm sends a cache key, a hint: to OpenAI's own endpoint under every setting but `off`, and to another endpoint only for a setting you state other than `off`. On GPT-5.6 and later at OpenAI's own address, the drive also marks the fixed part of each step without tools, for 30 minutes (added after version 0.48.0). Other providers' own caching applies (see [`realm agent`](realm-agent.md)). _Nothing is cached, silently_: below the model's minimum nothing is cached, and the provider says nothing about it. _Pay the write_: the request that writes a cache entry is billed for what it writes at the cache-write price (see [How a request is priced](../cache-economics.md#how-a-request-is-priced) and [What a run costs](../../guides/realm-agent.md#what-a-run-costs)).

The verdict is worked out the same way on every machine: Realm reads no key and no environment variable for it. The lines are printed like any other output, so in a log a value Realm hides elsewhere is hidden in them too. That includes the model id and the word `anthropic` when an environment variable holds the same text, for example `ANTHROPIC_MODEL=claude-sonnet-5-5` or `LLM_PROVIDER=anthropic`: the line then reads `[REDACTED]` where they stood. Realm hides an environment value only when it is 8 characters or more, so `openai` prints whole. In `--json`, both print whole (#885). With `--json`, `validate` gives the same facts in `cacheability`: see [the JSON output](../workflow/loader-diagnostics.md#--json).

`--model` needs `--provider`, `--floor` a whole number of tokens, 1 or more, and `--ratio` a number above 0. Otherwise the command prints one of these lines on standard error and exits with 1, with nothing on standard output, with or without `--json`:

```text
Error: --provider is required with --model: realm does not guess a model's provider. Add --provider anthropic or --provider openai.
Error: --floor must be a whole number of tokens, 1 or more (got '0').
Error: --ratio must be a number of characters per token above 0 (got '0').
```

A flag given last, with nothing after it, and a `--provider` other than `anthropic` or `openai` (in lower case) get the command line parser's own message instead, also on standard error with exit 1 and nothing on standard output: `error: option '--floor <tokens>' argument missing`, or `error: option '--provider <name>' argument 'foo' is invalid. --provider must be openai or anthropic.` A flag followed by an option that takes no value takes that option as its value. For `--floor` and `--ratio` that gets the `Error:` line above: `--floor --json` prints `Error: --floor must be a whole number of tokens, 1 or more (got '--json').` For `--provider` it gets the parser's message: `--provider --json` prints `error: option '--provider <name>' argument '--json' is invalid. --provider must be openai or anthropic.` `--model` refuses a value that starts with `-`, except a lone `-`: `--provider anthropic --model --json` and `--model --strict` print the message below on standard error, exit 1 and print nothing on standard output; write `--model=--json` to mean that model id. With a path given, a flag followed by an option that takes a value is read by the command line parser instead: `--floor --ratio 4` and `--floor --provider anthropic` print `error: too many arguments for 'validate'. Expected 1 argument but got 2: …` (`register` and `watch` name themselves; the path and the value follow). `--provider --floor 5` prints `error: option '--provider <name>' argument '--floor' is invalid. --provider must be openai or anthropic.` Each goes to standard error with exit 1 and nothing on standard output.

```text
error: option '--model <id>' argument is ambiguous: '--strict' looks like a flag.
Did you forget to specify the option argument for '--model'? To specify an option argument starting with a dash use '--model=-XYZ'.
```

## `register`

```text
realm workflow register <path> [flags]
```

Checks the file as `validate` does and, if it is accepted, stores a copy in the Realm home's store (`~/.realm/realm.db`), under the workflow's `id`. Runs are started from the stored copy. Registering a workflow again makes the new text its newest version: runs started from then on use it, and a run that is open keeps the version it is on.

| Flag                        | What it does                                                                                                                                        |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--strict`                  | Stores nothing and exits with 1 if there is any warning, [a run that is refused](#when-every-run-would-be-refused) included.                        |
| `--provider <name>`         | Describes only that provider's request, `anthropic` or `openai`, in the [cache lines](#the-cache-lines).                                            |
| `--model <id>`              | The model of the steps that name none. Needs `--provider`. Its minimum is read from your [economics file](../cache-economics.md#the-cache-minimum). |
| `--floor <tokens>`          | A minimum of your own to judge each agent step against, in tokens.                                                                                  |
| `--ratio <chars-per-token>` | Your own count of characters per token, in place of the estimate's range.                                                                           |

A project realm of another version ([`REALM_RELEASE_LINE_MISMATCH`](../workflow/loader-diagnostics.md#warning-codes)) is a warning: without `--strict` the workflow is registered and the warning printed; with it, nothing is stored. This was added in 0.46.0.

```bash
realm workflow register invoice-check
```

```text
Registered: invoice-check v1 (2 steps)
cache: step_one — anthropic 588 chars ≈ 338–765 tokens, with Anthropic's tool text · openai 304 chars ≈ 61–122 tokens (estimates: 2.5–5 chars/token, with margin)
anthropic: when realm agent or realm listen drives a step, realm marks its fixed part for caching, and on steps with tools the conversation at each turn, unless --prompt-cache turns it off; below the model's minimum nothing is cached, silently
openai: on OpenAI's own address realm sends a cache key and, for GPT-5.6 and later, marks the fixed instructions and the stable start of the prompt of each step without tools for 30 minutes, unless --prompt-cache turns it off; otherwise the provider's own rules decide — see https://developers.openai.com/api/docs/guides/prompt-caching (as of 2026-10-16)
anthropic: the cache is kept per workspace (per organization on Bedrock and Google Cloud), as Anthropic's page said on 2026-10-09: drives from different workspaces each pay the write
```

It prints the [cache lines](#the-cache-lines) after the description line.

When open runs of the workflow stay on an earlier version, one line under `Registered:` says how many, the day the latest of them last changed (`today`, or `on 25 Dec`), and the command that shows what moving them would change:

```text
Registered: refund v1 (2 steps)
3 open runs stay on an earlier version, the latest changed today. See what moving them would change: realm run move --workflow refund
```

It is not printed when the text is the one registered before, unless a run is behind in its code (below). Failed runs are not counted: each is moved by its ID. Runs that take the newest version by themselves ([`open_runs: follow`](../workflow/top-level-fields.md#open_runs)) are not counted either. See [`realm run move`](realm-run-acting.md#move). Added after version 0.51.0.

An open run also keeps [the project's code it was started with](../project-extensions.md#which-code-a-run-runs), so a corrected `pay.ts` leaves open runs behind too. `register` counts them, also when the workflow's text is the one registered before. `watch` does not. Added after version 0.51.0:

```text
Registered: refund v1 (2 steps)
1 open run stays on earlier code, changed today. See what moving it would change: realm run move --workflow refund
```

When some runs are behind in the version and others only in the code, the line says `2 open runs stay on an earlier version or on earlier code, …`.

When you register a new version of a workflow with a [`trigger`](../workflow/webhook-trigger.md), one line says to restart a [`realm listen`](realm-listen.md) that is running, unless both this version and the one before say `open_runs: follow` (added after version 0.51.0):

```text
Registered: refund v2 (3 steps)
A realm listen that is already running starts new runs on the version it read at its start. Restart it, so that they use this one.
```

Three lines say what a run started from now on will not keep (added after version 0.51.0). The first is for a project that is too big to copy, and names the folder that holds the most:

```text
The code of refund is not kept: it is over the limit of 500 MB (the biggest folder: data/models). Its open runs will use the code in the folder on that day.
```

The other limit is 50,000 files. When counting takes longer than two seconds, it stops there, and the words in brackets are `(most of what was counted is in data/models)`. The second line is for code that loads a file whose name is only known while it runs, and names at most three such places:

```text
Loads files whose names are only known while it runs: steps.ts:2. Files in the project's folder are kept with a run; one outside it is used as it is on that day.
```

The third is for a Node that [can't be kept](../project-extensions.md#which-code-a-run-runs), such as the one Debian and Ubuntu install:

```text
Node 24 as it is installed here can't be kept with a run, so open runs of refund will use the Node of that day. Install Node from nodejs.org to change that.
```

None of these lines stops the registration, and none is printed for a workflow with `open_runs: follow`, whose runs keep no code.

When the workflow lists files under [`workflow_context`](../workflow/services-profiles-and-context.md#send-the-text-that-was-approved), a line names what each run will keep of them, a folder with its size:

```text
Kept with each run: letter.txt, scripts (2 files, 71 B)
```

A file that only prompts and questions use, and that is missing, is marked `(not there now)`. Added after version 0.51.0.

A version is a text and the folder it was registered from. The same file registered from another folder is a new version, so open runs stay on the earlier one.

When the copy it replaces came from another folder that still exists, `register` stores the new copy and prints a warning that names both folders:

```text
⚠ Workflow 'support' was registered from /home/me/shop-a. It is now registered from /home/me/shop-b, and runs use this copy. Both share the memory saved under this name. If these are two projects, give one of them another id.
```

The sentence about memory is printed when a step of either copy has [`remember`](../workflow/step-fields.md#what-a-step-remembers-for-later-runs). A second copy of one project gets the warning too: another clone, or a new folder for each release while the old ones stay. A new version registered from the same folder gets none, and neither does a project whose old folder is gone. The warning does not count for `--strict`. Added after version 0.50.0.

A later version of Realm will let a project have a name, and its workflows then belong to it. `register` refuses such a workflow's `id` to any other folder, with the error [`STATE_WORKFLOW_HELD`](../error-codes.md#state), and stores nothing:

```text
Error: 'support' belongs to project shop-a (/home/me/shop-a), which needs a newer Realm. Update Realm in this project, then give it a name in realm.yaml. If this is an older release of shop-a, put its files in /home/me/shop-a.
```

`realm workflow watch`, `realm listen`, `realm agent --workflow`, `realm workflow run` and `realm callback key` refuse it with the same words. From the folder the registered copy came from, they go on as before. Added after version 0.50.0.

The stored copy also holds the text of every agent profile the workflow names, and the folder of the workflow's project. See [Deploy a project](../../guides/deploy.md).

**Exit code:** 0 if the workflow was stored, otherwise 1.

## `watch`

```text
realm workflow watch <path> [flags]
```

Registers the workflow, then registers it again each time the file or one of its profile files changes. It runs until you stop it with Ctrl+C. Each line it prints begins with the time.

| Flag                        | What it does                                                                                                                                        |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--provider <name>`         | Describes only that provider's request, `anthropic` or `openai`, in the [cache lines](#the-cache-lines).                                            |
| `--model <id>`              | The model of the steps that name none. Needs `--provider`. Its minimum is read from your [economics file](../cache-economics.md#the-cache-minimum). |
| `--floor <tokens>`          | A minimum of your own to judge each agent step against, in tokens.                                                                                  |
| `--ratio <chars-per-token>` | Your own count of characters per token, in place of the estimate's range.                                                                           |

It prints the [cache lines](#the-cache-lines) after a `Registered` line, starting with the first save that has an agent step, and again only when they differ from the last block printed. The lines for each provider are printed once, in the first block that shows a size for that provider or a step that calls tools.

```text
Watching invoice-check/workflow.yaml — press Ctrl+C to stop
[2026-10-27T16:56:26.020Z] Registered: invoice-check v1 (2 steps)
[2026-10-27T16:56:26.020Z] cache: step_one — anthropic 588 chars ≈ 338–765 tokens, with Anthropic's tool text · openai 304 chars ≈ 61–122 tokens (estimates: 2.5–5 chars/token, with margin)
[2026-10-27T16:56:26.020Z] anthropic: when realm agent or realm listen drives a step, realm marks its fixed part for caching, and on steps with tools the conversation at each turn, unless --prompt-cache turns it off; below the model's minimum nothing is cached, silently
[2026-10-27T16:56:26.020Z] openai: on OpenAI's own address realm sends a cache key and, for GPT-5.6 and later, marks the fixed instructions and the stable start of the prompt of each step without tools for 30 minutes, unless --prompt-cache turns it off; otherwise the provider's own rules decide — see https://developers.openai.com/api/docs/guides/prompt-caching (as of 2026-10-16)
[2026-10-27T16:56:26.020Z] anthropic: the cache is kept per workspace (per organization on Bedrock and Google Cloud), as Anthropic's page said on 2026-10-09: drives from different workspaces each pay the write
[2026-10-27T16:56:28.472Z] Registered: invoice-check v1 (2 steps)
[2026-10-27T16:56:30.472Z] Invalid workflow: 'version' must be a number
[2026-10-27T16:56:32.473Z] Registered: invoice-check v2 (2 steps)
```

A file that is refused is reported, and the copy registered before it stays in place. `watch` keeps running.

When a save leaves open runs on an earlier version, `watch` prints the line [`register`](#register) prints about them, and again only when their number has changed since. Added after version 0.51.0.

When `watch` replaces a copy registered from another folder that still exists, it prints the warning [`register`](#register) prints. Added after version 0.50.0.

`watch` prints the lines for each provider once, in the first block that shows a size for that provider or a step that calls tools. After that block, a block carries the step lines only, so a log read from the middle can show step lines without them. A block is printed only when its lines differ from the last block printed. A save that leaves them as they were prints `Registered:` and no cache lines, and so does a repair that returns them to the block printed before a refused save. Lines that change and then change back are printed again. With `--model`, `watch` reads your economics file on each save of the workflow file or of one of its profile files, not when the economics file itself changes: an edit to it prints nothing until the next such save.

If the watched folder is removed, `watch` stops:

```text
Error: The watched directory no longer exists — deleted, or moved out from under the watch. Nothing is watched any more; restart 'realm workflow watch' when the path exists again.
```

**Exit code:** 1 if the file does not exist when `watch` starts, or if the watched folder is removed.

## `list`

```text
realm workflow list [--json]
```

Lists the registered workflows in order of ID.

```text
ID             NAME           VERSION  ORIGIN  SCHEMA       CHECKED
invoice-check  invoice-check  1        human   1 (current)  passes 0.52.0

1 workflow registered.
```

| Column    | Holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ID`      | The workflow's `id`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `NAME`    | Its `name`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `VERSION` | Its `version`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `ORIGIN`  | `human` for a workflow registered from a file; `agent` for one made by `create_workflow`.                                                                                                                                                                                                                                                                                                                                                                                                  |
| `SCHEMA`  | The format of the stored copy, and whether it is the format this version of Realm writes. A copy a later or an older version of Realm registered is never in the table: it is counted under the ⚠ lines.                                                                                                                                                                                                                                                                                   |
| `CHECKED` | Whether the stored copy passes the installed version's rules, by the newest check that version recorded: `passes <v>`, `fails <v>`, `<v>, not <W>` (checked by another version only), `no record` (not yet judged by `register`, `watch` or `validate --registered` of a version that keeps one: a copy `listen`, `agent --register` or `create_workflow` stored, or one registered before). `register`, `watch` and `validate --registered` write the record; added after version 0.51.0. |

With `--json`:

```json
{
  "workflows": [
    {
      "id": "invoice-check",
      "name": "invoice-check",
      "version": 1,
      "origin": "human",
      "schema_version": 1,
      "current": true,
      "check": {
        "standing": "passes",
        "realm": "0.52.0",
        "verdict": "pass",
        "findings": [],
        "not_run": [],
        "checked_at": "2026-12-26T23:40:13.346Z"
      }
    }
  ],
  "unreadable": [],
  "mismatched": []
}
```

The text output counts the copies it cannot list on its last line, and names them on standard error, one ⚠ line per kind, each ending ` — realm cannot audit what it cannot read.`:

```text
⚠ 1 workflow in the registry has a damaged stored copy: bad — realm cannot audit what it cannot read.
⚠ 1 workflow in the registry was registered by a later version of Realm: new — realm cannot audit what it cannot read.
⚠ 1 workflow in the registry was registered by an older version of Realm: old; re-register each from its source (realm workflow register <path-to-workflow>) — realm cannot audit what it cannot read.
```

The store reports these three kinds: a damaged stored copy, a copy a later version of Realm registered, and a copy an older version registered (added after version 0.48.0, which named the stored files instead).

`unreadable` lists the registered copies that could not be read, each with its `workflow_id`, its `class` (`parse`, `newer` or `legacy`) and the `reason`. `mismatched` is always empty: the store keeps each copy under the `id` inside it. `check.standing` is `passes`, `fails`, `unchecked` or `no_record`; its other fields are `null` under `no_record`; `findings` holds the refusal's lines, as `validate --json` lists them in `errors`; `not_run` names the context checks that cannot run for the copy (a copy `create_workflow` made has no source folder), empty when all ran or when the loader refused the copy before they ran. A copy that fails is named on standard error with its first finding, and the copies not checked by this version on an ℹ line that names the command to run; both lines are part of the report, not silenced by `REALM_NO_NUDGE`. With no workflows registered, the table is empty and the last line reads `0 workflows registered.`

**Exit code:** 0.

## `run`

```text
realm workflow run <path> [flags]
```

Runs the workflow in the terminal, one step at a time, asking you for each step's answer and for each gate's choice. It is meant for trying a workflow while you write it. The workflow does not have to be registered.

| Flag                         | Default            | What it does                                                                                                                                                                                               |
| ---------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--params <json>`            | `{}`               | The run's parameters.                                                                                                                                                                                      |
| `--params-from-run <run-id>` | None               | Starts with the parameters of an earlier run of this workflow, read from that run's record as they were given, not as any output showed them. Cannot be given with `--params`. Added after version 0.47.1. |
| `--extensions-module <path>` | None               | Loads this code file in place of the files named by the workflow's `extensions`.                                                                                                                           |
| `--project <dir>`            | The current folder | The project whose `realm.yaml` applies if the workflow has no project of its own.                                                                                                                          |
| `--mint-writer-nonce`        | Off                | Marks each attempt's trace entries with a fresh identifier.                                                                                                                                                |

`--project` refuses a value that starts with `-`, except a lone `-`; write `--option=value` for one.

`--params-from-run` refuses a run of another workflow (`Error: run '<run-id>' is a run of workflow '<other>', not '<this>'; its params are not this workflow's.`) and refuses to be given with `--params` (`Error: give --params or --params-from-run, not both.`). `realm run abandon` prints a command that uses it.

Parameters given with `--params`, and an answer typed at a step's prompt, are recorded as given. When they hold a mark Realm prints in place of a hidden value, such as `[REDACTED]`, a warning says so: `Warning: This answer holds '[REDACTED]': a value Realm hid when it showed it, sent back. Realm records what was sent, the marker included, so the run now holds the marker, not the value. Send the value itself, or leave the field out. An answer with no marker is recorded as sent.` For an answer typed at a step's prompt, the same sentence is printed indented under the prompt, without `Warning:`. Added after version 0.47.1.

It needs a terminal. Started without one, it creates no run:

```text
Error: dev-mode run is interactive — it prompts on stdin for every step and gate, and stdin here is not a terminal. No run was created. Scripted flows: 'realm workflow test' drives fixtures; 'realm listen' / 'realm agent' are the production drives. To run this workflow by hand, use a real terminal.
```

A step that does not return `ok` prints a line that starts with `✗`, then the reply's status and the reason. When the step that stopped is one the engine ran after the step you answered, the line names it:

```text
  ✗ error (step 'file', run by the engine after 'classify' finished): Handler 'file_ticket' threw: the filing system is down
```

This was added in 0.46.0; version 0.45.0 prints `✗ error: …` without naming the step.

When the engine runs steps after the step you answered, that step's `✓` line shows the step's own hash, not the last step's, and when they stop at a question its `✓` line comes before `Gate opened for '<step>'.` A step that waits at its own question prints `Gate opened for '<step>'.` only. Added after version 0.50.0, whose `✓` line showed the last step's hash, and which printed no `✓` before a question the engine's steps reached.

A gate's prompt closes when its question is settled while it waits: by its time running out, when the gate declares an `on_expiry` (this process carries the expiry out and prints its own `⏰` line), or by another process — `realm run respond` from another terminal, `realm run advance`, `realm run drain --expired` or `realm listen`. Those read the version of the workflow the run is held to, so they act on the run although its file was never registered. It then prints what the run's record holds, in the words of `realm run inspect`, and the run goes on:

```text
  Choice [ship/hold]: ⏰ gate '02ebe774-…' on 'review' had expired 0s before this call (deadline 2026-10-09T09:20:00Z) — this timer call first carried out its declared settle_default: the default choice 'hold' was recorded (enacted_via: timer).

  This prompt is closed: the question on 'review' is no longer open — Answer: hold · settled by the gate's expiry (no answer in time).
```

When no answer was recorded (an `on_expiry: abort`), the line ends `— no answer was recorded; the run is 'aborted'.` The prompt reads the run's record twice a second while it waits. When that read and this process's own timer settle the same question within a few milliseconds, the `⏰` line and the `This prompt is closed:` line can appear in either order. Added after version 0.46.0, whose prompt stayed open and refused what was typed after the question was settled.

When a step, a cleanup step included, runs a project's or host's code in place of one of Realm's built-ins, the command prints `⚠ Step '<step>' was served by <code>.` on stderr, once per line, for each step that runs while it drives. After a question's time runs out it waits for the cleanup that follows before it reads the run again. Added after version 0.50.0.

An `auto` step's prompt closes the same way when another process takes or runs that step while the prompt waits (`realm run advance`, `realm agent`, an `execute_step` call): it prints `This prompt is closed: step '<step>' was taken by <program>, and completed; not run here.`, or `… was taken by <program>; not run here.` while the other process still holds it, and goes on. While an agent step's prompt waits, the command holds the step's claim, so no other driver does the step's work: `realm run inspect` shows the step taken by this program (`via run`), `realm agent` waits for it and asks no model, and an `execute_step` call is refused with `Step '<step>' cannot be called now: it is held by a claim with no deadline …` `realm agent` holds an agent step while its model works on it. So on a run this command started (it cannot join a run it did not start), when it reaches a step a `realm agent` drive holds, it prints `• Step '<step>' was taken by <program> at <time>; its program held the claim's lease when it was checked. Waiting up to 60s for the run's record to change.`, then hands the run back as for any step another process holds. When that drive was killed, the line says no program held the claim's lease; the command waits the same 60 seconds and hands the run back with the command that frees the step and, for an agent step `realm agent` has not taken back since a person last reclaimed it, the `realm agent` command that takes it back (only `realm agent` takes such a step back; added after version 0.50.0, before which `realm agent` held nothing while its model worked: a prompt opened during that call took the step with no word of the call, and the model's answer was not recorded; a drive killed during its model call left no claim, so the prompt ran the step at once). Like any claim on an agent step, it has no time limit: `realm run list --stuck` lists the run (`<step>=claim_unknown_age`) while the prompt waits. The command lets the claim go when you answer (the engine then takes it for the answer), when you leave the prompt, and when it is ended by SIGHUP, SIGINT or SIGTERM (it then exits with 128 plus the signal's number); a command killed outright (SIGKILL) leaves it, and the command `realm run reclaim <run>` prints for the step releases it (with `--claimed-at`, the time the claim was taken: added after version 0.50.0). When another process takes or runs the step between your answer and the engine's claim for it, the answer is not recorded: `Not run here: step '<step>' was taken by <program>, and completed; the answer typed here was not recorded.` (or `… was taken by <program>; …` while that process holds it) The agent step's prompt closes when another process removed its claim (`This prompt is closed: the claim it held on step '<step>' was removed by another process, and the step has not run.`; the step is asked for again if it is still ready) or the run ended. A step's prompt also closes when another process opens a question: `This prompt is closed: a question is open on '<question step>', and '<step>' waits for its answer.`, and the step is asked for again after the answer. When another process settles the step, takes it over, removes its claim or ends the run while the engine runs it after your answer, the line is the one `realm run advance` prints — `• Step '<step>' was taken by <program>, and completed; this program's outcome for it was not recorded.`, for one — and the command goes on with what is left; never `✗ error:`. While another process holds a step and nothing else is ready, it waits for that process, as `realm agent` does, and says so: `• Step '<step>' is in flight, taken by <program> since <time>: waiting up to 60s for the run's record to change.` When the record changes it runs what is ready; when the record has not changed for 60 seconds it prints `• Step '<step>' has been in flight since <time>, taken by <program>; the record has not changed for 60s.` followed by the step's held line, the one [`realm run advance`](realm-run-acting.md#advance) prints (added after version 0.50.0, which ended `If the program that took it is gone: realm run reclaim <run> --step <step> --force`), and hands the run back at that step, with the ways on that fit a step another program is still running: `realm run advance`, once the step is no longer in flight, runs what the engine then owes and names an agent step or a question that is ready; for a step whose deadline has passed, once it is freed, and `realm run reclaim <run>` prints its command; for an agent step whose claim's lease no program held, and which `realm agent` has not taken back since a person last reclaimed it, the line opens `let realm agent --run-id <run> --provider <provider> --model <model> take '<step>' back, or` (added after version 0.50.0). For a claim that names a lease, as a `realm agent` drive's does, the two lines read `• Step '<step>' was taken by <program> at <time>; <what the lease check found>. Waiting up to 60s for the run's record to change.` and `• Step '<step>' was taken by <program> at <time>; the record has not changed for 60s.` (added after version 0.50.0). Added after version 0.46.0:

```text
• Step 'sleep' has been in flight since 2026-10-08T12:34:50.336Z, taken by dana@host (from the OS user, via advance); the record has not changed for 60s. 'sleep' is held; wait for it. Its deadline is ahead (2026-10-08T13:35:50.336Z); if its program is still running, the step runs twice. It is not declared idempotent, so running it again may repeat its effects. To free it anyway, run: realm run reclaim 7d1f0c2e-5a8b-4c36-9e21-3b6f8d0a4c17 --step sleep --claimed-at 2026-10-08T12:34:50.336Z --force
Stopped waiting — detached from run '7d1f0c2e-5a8b-4c36-9e21-3b6f8d0a4c17' at step 'sleep' (phase: running). The run is saved.
  Go on:     once 'sleep' is no longer in flight, realm run advance 7d1f0c2e-5a8b-4c36-9e21-3b6f8d0a4c17
  Inspect:   realm run inspect 7d1f0c2e-5a8b-4c36-9e21-3b6f8d0a4c17
```

The gate's prompt shows the question before its choices: the gate's `message` as it was stored when the gate opened; a gate with no `message` shows none, since the step's `prompt` is never shown as the question. Below it, `Preview:` shows the step's output, through the step's `display` when it has one. Each of its lines is printed as written, with any other control character written as the escape `realm run inspect` writes in its `Message:` line (a tab as `\t`, an escape character as `\u001b`): `Question: Ship it?` for one line, and for more, `Question:` with each line indented below it. Added after version 0.46.0.

Leaving a prompt with Ctrl+D or Ctrl+C keeps the run and says how to carry on:

```text
Prompt cancelled — detached from run '00ac2e9c-6728-4fb4-8ba0-234617eff305' at step 'note' (phase: running). The run is saved.
  Drive it:  realm agent --run-id 00ac2e9c-6728-4fb4-8ba0-234617eff305 --provider <provider> --model <model>
             If a realm workflow run or realm agent is still waiting on this run, it goes on by itself; the line above is for when none is.
  Inspect:   realm run inspect 00ac2e9c-6728-4fb4-8ba0-234617eff305
  Discard:   realm run abandon 00ac2e9c-6728-4fb4-8ba0-234617eff305
```

The lines after the first are the ways on that fit the run as its record stands when you leave. `Drive it` is printed only when an agent step is ready. When the engine owes work, as when you leave an `auto` step's prompt, `Advance:` gives the call that runs it with no model, above `Drive it` when both hold (the line under them then ends `the lines above are for when none is.`), and in place of `Respond` for a question whose time is up and that declares `on_expiry`:

```text
Prompt cancelled — detached from run '5b0c2f4e-8d1a-4e7b-9c63-2a7f1e9d4b80' at step 'fetch' (phase: running). The run is saved.
  Advance:   realm run advance 5b0c2f4e-8d1a-4e7b-9c63-2a7f1e9d4b80 — for what the engine owes ('fetch'), with no model
             If a realm workflow run or realm agent is still waiting on this run, it goes on by itself; the line above is for when none is.
  Inspect:   realm run inspect 5b0c2f4e-8d1a-4e7b-9c63-2a7f1e9d4b80
  Discard:   realm run abandon 5b0c2f4e-8d1a-4e7b-9c63-2a7f1e9d4b80
```

With more than one step owed, the `Advance:` line says where that call stops, as the preview of `realm run advance` does: `— for what the engine owes ('approve', 'fetch'), with no model; it runs them until a step opens a question, fails or ends the run`. A question that can be answered gets `Respond:`, the answer command with the choices as a placeholder to replace, `realm run respond <id> --gate <gate-id> --choice <one of: ship, hold>` (bash and sh refuse to run it as printed), or with the choice itself when the question has only one. Added after version 0.46.0, whose `Respond` line gave the choices as `ship|hold`, which a shell runs as a pipe: pasted, it records the first choice.

`realm run advance` reads the version of the workflow the run is held to, as `realm agent`, `realm run respond` and `realm run drain` do, so it runs a workflow file that was never registered. Version 0.51.0, which could not, printed a `First:` line with the `realm workflow register` command above them; it is printed now only when the workflow's text cannot be read from the store at all.

When neither holds: a run that cannot go on from here (an `auto` step whose input its schema refuses, left at its prompt, for one) gets the lines `realm run respond` prints for such a run, each step that cannot run and then the way out (for that step, `'<step>' cannot run (input_schema): <why>.`, then — for a step that builds no input from an `input_map` — `'<step>' takes its input from an operator, checked against its input_schema; no realm command supplies it.` (added after version 0.47.0), and `Run <id> stays open (phase 'running'): for '<step>', start a run with params that fit, or correct its input_schema and register the workflow again; then, after a fix, realm run move <id> --force and realm run advance <id> — or end it: realm run abandon <id>`; for a step that builds its input with an `input_map`, `for '<step>', correct its input_map or its input_schema and register the workflow again`), then `Inspect`; a step in flight in another program gets the `Go on:` line shown above and `Inspect`; and a run with nothing ready gets `Inspect` and `Discard` alone, as when the command stalls with nothing ready (`Workflow stalled — detached from run …`; a first step whose `when` is never true, for one). When the engine owes work this command does not run — a guard, for one: the command runs only the steps it prompts — it is not stalled: it says `The engine owes '<step>', which this command does not run.`, and the map starts `Engine work owed — detached from run …` and gives the `Advance:` line (added after version 0.46.0). A run that has ended gets `Inspect`, after a `Resume:` line, `realm run resume <id> --from <step>` (`--from <one of: …>` for several), when a step failed that `realm run resume` takes. Before them, an `Ended:` line says how the run ended, as the last line does below, when nothing the command printed has said it (added after version 0.50.0). Added after version 0.46.0, whose map printed `Drive it` whenever no question was open and the run had not ended, and `Inspect` alone for a run that had ended.

Ctrl+C typed at a prompt is a key the prompt reads, so it leaves the prompt as above, with exit code 1. A signal sent to the command, SIGINT (`kill -INT <pid>`) or SIGTERM, is not read by the prompt: the command ends at once and prints nothing, none of the lines above. The run is kept; the `Run ID:` line the command printed when it started names it. A shell shows 128 plus the signal's number as the command's exit code (130 for SIGINT).

Ctrl+C or Ctrl+D while no question is open (a step or a cleanup step is running, or the command is waiting for another program's step) stops the command at once, prints what is left as the run's record holds it then, and sends the stop signal to what the running step started, as Ctrl+C in a terminal does. After Ctrl+C the command ends by SIGINT, which a shell shows as 130; after Ctrl+D its exit code is 1. A second press while the lines are being made ends it at once, without them. Text you type while no question is open is thrown away, as before, and Ctrl+D does nothing while such text is on the line. Added after version 0.50.0, whose command did nothing at the first press.

When the stop cuts a cleanup step, the lines name it, and the cleanup steps that had not started. `realm run drain` finishes them, after the time the line gives when a step was running: until then that step is held.

```text
Stopped — detached from run '629a3f0e-1b7c-4d52-9f55-0c6a8e2d4b11' (phase: completed). The run is saved.
  Cleanup not finished: 'tidy' was running and may have done part of its work. Not started: 'notify'.
  Clean up:  after 2026-12-24T22:58:36Z: realm run drain 629a3f0e-1b7c-4d52-9f55-0c6a8e2d4b11 --force
  Inspect:   realm run inspect 629a3f0e-1b7c-4d52-9f55-0c6a8e2d4b11
```

When it cuts an ordinary step this command was running, the step stays marked as running until you free it:

```text
Stopped — detached from run 'dc62b7a4-90de-4a11-8c3f-5e2d7b9a1f04' at step 'work' (phase: running). The run is saved.
  Cut off:   'work' was running and may have done part of its work. Realm keeps it marked as running until you free it.
  Free it:   realm run reclaim dc62b7a4-90de-4a11-8c3f-5e2d7b9a1f04 --step work --claimed-at 2026-12-24T22:58:06.114Z --force
  Then:      realm run advance dc62b7a4-90de-4a11-8c3f-5e2d7b9a1f04
  Inspect:   realm run inspect dc62b7a4-90de-4a11-8c3f-5e2d7b9a1f04
```

Otherwise the lines are those for leaving a prompt, above, with `Stopped` in place of `Prompt cancelled`: a step another program is running is never said to be cut, and gets the `Go on:` line.

To drive the run with `realm agent`, fill in `<provider>` and `<model>` with the provider and model you want: a run started by `realm workflow run` has not been driven by a model. When the workflow names a model for every agent step still to come, the line has no `--model <model>` (added after version 0.51.0). The `Drive it` line also repeats the `--extensions-module`, `--project` and `--mint-writer-nonce` you gave `realm workflow run` (none in this example), as you typed them: run it from the folder you started that command in. If the workflow file was never registered, register it first (`realm workflow register <file>`). Until then the command stops with `Error: Workflow '<id>' is not registered in this workflow store, and the store does not know the file it came from, so no path to it is recorded. …`, and after it the same command drives the run. Version 0.45.0 prints the `Drive it` line without `--provider <provider> --model <model>` and without those flags.

An `auto` step's answer is the one you type, so a step whose input its schema refuses is asked for again — except a step that builds its input with an `input_map` (one with a `handler` or a `uses_service`): its schema checks what the map builds, which no typed answer changes. A step that no typed answer can unblock — a failed precondition, an invalid `trust`, a handler or adapter this program lacks, an input its `input_map` builds that its schema refuses — is not asked for. When nothing else can run, the run stops there, names each such step and gives the way out. Added after version 0.46.0:

```text
Workflow stalled: nothing else can run.
'compute' cannot run (precondition): Precondition failed for step 'compute'. Precondition failed: 'check.ok == true'. Resolved value: false.
Run 2a319588-0843-41c4-b28b-44f88ecb0752 stays open (phase 'running'): correct the workflow, register it again, then realm run move 2a319588-0843-41c4-b28b-44f88ecb0752 --force and realm run advance 2a319588-0843-41c4-b28b-44f88ecb0752 — or end it: realm run abandon 2a319588-0843-41c4-b28b-44f88ecb0752
```

The last line is `Run complete. Phase: <phase>`. When an engine failure ended the run with a failed step `realm run resume` takes, one more line gives the command that makes it runnable again — `  Resume:    realm run resume <run-id> --from <step>`, the line the detach map gives (added after version 0.46.0). When the run did not complete and nothing the command printed has said how it ended — another program ended it, or a guard after a step ended it — a line says it, read from the run's record only, once: `  Ended:     <how it ended>`, such as `  Ended:     Step '<step>' failed.` or `  Ended:     Guard step '<step>' aborted the run: "<message>".`; for an abandoned run with the way on, `  Ended:     It was abandoned, with the reason "<reason>". To run the work again, start a new run.` (`It was abandoned; no reason was given.` when none was given; `It was abandoned with 'realm run abandon', by <name> (<how>), with the reason "<reason>".`, `It was abandoned with the assistant's 'abandon_run' tool, on the Realm server running as <name> (<how>), with the reason "<reason>".` or, for a caller with one of `realm serve`'s named keys, `It was abandoned with the assistant's 'abandon_run' tool, by <name> (from the server's key), with the reason "<reason>".` when the record names the program that ended it, added after version 0.50.0), never `realm run resume`, which would erase that ending and its reason. A line above that already said it — the step's `✗` line, the guard's lines after an answer, the `⏰` or `⚠` line of a question whose time limit ended the run — means no `Ended:` line (added after version 0.50.0, which gave the line for an abandoned run only, and said an operator ended it). When the ending left cleanup steps `pending`, the next line names the command that runs them: `Cleanup step left pending: '<name>' — to run it with code that has its handler: realm run drain <run-id> --force` (added after version 0.46.0). [Call a service](../../guides/call-a-service.md) shows one.

[Install Realm and run a workflow](../../start/install-and-first-run.md) shows a whole session.

**Exit code:** 0 if the run completed; 1 if it ended in any other way, if nothing else could run, if it stopped waiting for a step another program holds, if you left a prompt with Ctrl+C or Ctrl+D, or if there was no terminal. A signal sent to the command gives 128 plus the signal's number, as above. Ctrl+C while no question is open gives 130 too, and Ctrl+D then gives 1.

When its output goes to a file or a pipe, `realm workflow run` runs its work in a second process and keeps the first to mask what reaches the file or pipe, as `realm agent` does; `kill` on the first process stops both. Its prompts still reach your terminal when your error output is one; with both outputs in a file you type without seeing the prompt, as before. Ctrl-Z at a prompt and `fg` work as on a terminal.

## `test`

```text
realm workflow test <path> -f <dir> [--extensions-module <path>]
```

Runs every fixture file in `<dir>` against the workflow and prints one line for each.

| Flag                         | What it does                                                                     |
| ---------------------------- | -------------------------------------------------------------------------------- |
| `-f`, `--fixtures <dir>`     | The folder that holds the fixture files. Required.                               |
| `--extensions-module <path>` | Loads this code file in place of the files named by the workflow's `extensions`. |

```text
Realm Test — ./
  PASS a discarded summary is not published
  PASS a good summary is published

2/2 passed
```

When a fixture's error takes several lines, the second and later lines are indented under its `FAIL` line. A fixture whose step's precondition fails, with nothing else left to run ([what each failure prints](../testing-package.md)):

```text
Realm Test — flow
  FAIL one: Workflow stalled: nothing else can run.
    'compute' cannot run (precondition): Precondition failed for step 'compute'. Precondition failed: 'check.ok == true'. Resolved value: false.

0/1 passed
```

Added after version 0.46.0, which prints the second and later lines at the start of the line, and fails this fixture with `Workflow stalled: exceeded maximum loop iterations`.

A step that is handed [the place of a listed file](../workflow/services-profiles-and-context.md#run-the-script-and-send-the-file-that-the-run-began-with) gets a copy, as in a run. It is kept in [`code/`](../environment-and-files.md) in the Realm home, and goes with the others that no run needs. Added after version 0.51.0.

See [Test a workflow](../../guides/test-a-workflow.md).

**Exit code:** 0 if every fixture passed; 1 if one failed, or if the folder does not exist: `Error: fixtures directory does not exist: invoice-check/fixtures`.

## `--extensions-module`

On `validate`, `run` and `test`, this flag replaces the code files the workflow names. It is for repairs, such as a code file that has moved. Realm says when it is in use:

```text
[realm] --extensions-module override active: loading './alt.mjs' (resolved: /srv/shop/alt.mjs). Declared workflow extensions are IGNORED.
```

## See also

- [What the loader refuses and warns about](../workflow/loader-diagnostics.md)
- [Write your first workflow](../../guides/first-workflow.md)
- [Upgrade Realm](../../guides/upgrade.md) covers `list` and `validate --registered` after an upgrade.
