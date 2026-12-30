# Services, tool servers, step templates, profiles and workflow context

<!-- description: Reference for services, mcp_servers, templates, agent profiles, workflow_context, context_wrapper and protocol: their keys, rules and when files are read. -->

This page covers the top-level blocks of `workflow.yaml` that steps draw on: `services`, `mcp_servers`, `templates`, agent profiles (`profiles_dir`), `workflow_context` with `context_wrapper`, and `protocol`. For each it gives the keys, the rules, and when Realm reads the files involved.

## `services`

A map from a name you choose to a service. An `auto` step calls a service with `uses_service: <name>`.

| Key          | Type                                                     | Required | What it holds                                                                                                 |
| ------------ | -------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| `adapter`    | text                                                     | Yes      | The name of the adapter that does the call: a built-in one, one from `realm.yaml`, or one from your own code. |
| `trust`      | `engine_delivered`, `engine_managed` or `agent_provided` | No       | A label passed to the adapter with each call. Realm itself does not act on it.                                |
| `rate_limit` | map                                                      | No       | Limits how often the service is called.                                                                       |

```yaml
services:
  files:
    adapter: filesystem
    trust: engine_delivered
```

No other key is allowed: `Service 'files': unknown key 'colour'`. The keys inside `rate_limit` are not checked. A step that names a service the block does not have is refused:

```text
Invalid workflow: Step 'a': uses_service 'files' is not defined in 'services' (step at line 5)
```

`realm workflow validate`, `register` and `watch` warn when a step uses a service whose adapter the project does not provide (`ADAPTER_NOT_PROVIDED`, added after version 0.49.0). A step whose adapter cannot be found is blocked when the run reaches it. See [Call a service with an adapter](../../guides/call-a-service.md).

### `rate_limit`

| Key                      | Type   | What it does                                                                                        |
| ------------------------ | ------ | --------------------------------------------------------------------------------------------------- |
| `requests_per_second`    | number | How many calls a second are let through. Later calls wait.                                          |
| `burst`                  | number | How many calls may go at once before waiting starts. Without it, the same as `requests_per_second`. |
| `fallback_retry_seconds` | number | How long to wait when the service answers "too many requests" and does not say how long.            |
| `min_retry_seconds`      | number | The shortest wait after such an answer, even if the service names a shorter one.                    |
| `max_retry_seconds`      | number | The longest wait accepted. If the service asks for more, the step fails without waiting.            |

With `requests_per_second: 1`, three steps that each called the service once finished 0.0, 2.0 and 3.0 seconds after the run started. Each waiting step's record shows the wait as its duration.

The limit is kept by the process that runs the steps. Two processes driving runs of the same workflow each keep their own.

## `mcp_servers`

A list of tool servers that agent steps can take tools from when `realm agent` drives them.

| Key         | Required | What it holds                                                                                              |
| ----------- | -------- | ---------------------------------------------------------------------------------------------------------- |
| `id`        | Yes      | The name steps use for the server, as in `tools: [notes:read_text_file]`.                                  |
| `transport` | Yes      | `stdio`, the only value.                                                                                   |
| `command`   | Yes      | The program to start.                                                                                      |
| `args`      | No       | Its arguments.                                                                                             |
| `env`       | No       | Environment variables for it. `'${NAME}'` is replaced by the value from the shell that runs `realm agent`. |

See [Give an agent step tools](../../guides/agent-tools.md).

## `templates`

A template is a named group of steps with blanks. A step entry that says `use_template` is replaced, when the file is loaded, by the template's steps with the blanks filled in.

```yaml
templates:
  check:
    params:
      topic:
        required: true
      tone:
        default: neutral
    steps:
      look:
        description: 'Check the note for {{ topic }}, in a {{ tone }} tone ({{ prefix }}).'
        execution: agent
      fix:
        description: 'Fix {{ topic }}.'
        execution: agent
        depends_on: ['{{ prefix }}_look']

steps:
  spelling:
    use_template: check
    prefix: spelling
    params:
      topic: spelling mistakes
  facts:
    use_template: check
    prefix: facts
    params:
      topic: wrong facts
      tone: strict
```

This file loads as four steps:

| Step            | Description                                                         | Depends on      |
| --------------- | ------------------------------------------------------------------- | --------------- |
| `spelling_look` | Check the note for spelling mistakes, in a neutral tone (spelling). | —               |
| `spelling_fix`  | Fix spelling mistakes.                                              | `spelling_look` |
| `facts_look`    | Check the note for wrong facts, in a strict tone (facts).           | —               |
| `facts_fix`     | Fix wrong facts.                                                    | `facts_look`    |

**In the template:**

| Key      | What it holds                                                                                         |
| -------- | ----------------------------------------------------------------------------------------------------- |
| `params` | The blanks. Each has `required: true`, or a `default`, or neither.                                    |
| `steps`  | Ordinary steps. In any text value, `{{ name }}` is a blank and `{{ prefix }}` is the caller's prefix. |

**In the entry that uses it:**

| Key            | Required | What it holds                                    |
| -------------- | -------- | ------------------------------------------------ |
| `use_template` | Yes      | The template's name.                             |
| `prefix`       | Yes      | Put before each step's name, with an underscore. |
| `params`       | No       | Values for the blanks.                           |

The entry's own name, `spelling` above, is not kept. To refer to a step of the same template, write `{{ prefix }}_<step>`, as `fix` does.

Blanks are filled when the file is loaded, before a [loop](input-map-and-templates.md#loops-and-conditions) is read: a blank with the same name as a loop's item replaces `{{ <name> }}` inside the loop. Give a loop's item a name no blank has.

### Rules

- `prefix` is required: `Step 'spelling': use_template requires a non-empty 'prefix'`.
- A required blank must be given: `Step 'spelling': template 'check' requires param 'topic'`.
- The template must exist: `Step 'spelling': use_template references unknown template 'nope'`.
- A value given for a blank the template does not have is ignored. So is any other field on the entry.
- If a step you wrote has the same name as a step a template produces, the step you wrote is kept and the template's is dropped. No warning is printed.

## Agent profiles

A profile is a Markdown file of standing instructions for a model, kept apart from the workflow so that several steps can share it.

```yaml
profiles_dir: personas

steps:
  review:
    description: Give a verdict on the note.
    execution: agent
    agent_profile: reviewer
```

`agent_profile: reviewer` names the file `reviewer.md` in `profiles_dir`. Without `profiles_dir`, the folder is `profiles`, beside the workflow file.

- **The file is read when the workflow is registered.** Its text is stored in the registered copy. Editing the file afterwards changes nothing until you register again.
- **A missing file is refused** by `realm workflow validate` and `realm workflow register`:

  ```text
  Invalid workflow: Step 'a': agent_profile 'nobody' not found. Searched: …/profiles/nobody.md
  ```

- **`realm agent` gives the text to the model** with the step's prompt. An assistant connected over MCP receives it from `get_workflow_protocol`, as the step's `agent_profile_instructions`.
- **The record names the profile.** `realm run inspect` shows `[profile: reviewer]` on the step, and the run's record keeps a hash of the text that was used.

## `workflow_context`

`workflow_context` names files whose text any prompt or gate message can include, and a step's `input_map` can hand to its code.

```yaml
workflow_context:
  glossary:
    source:
      path: ./glossary.md
    description: Terms used in the notes.
```

| Key              | Required                 | What it holds                                                                                                                                            |
| ---------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `source.path`    | Yes, or `source.program` | The file, relative to the workflow file.                                                                                                                 |
| `source.program` | No                       | In place of a file, a program of the machine: its name, or its full path.                                                                                |
| `source.version` | No                       | With `program`, the word that it answers with its version: `--version`, `-version`, `version`, `-V` or `-v`. Without it, Realm never starts the program. |
| `description`    | No                       | What the file contains. For readers of the workflow.                                                                                                     |

A prompt includes the text with `{{ workflow.context.glossary }}`. `context_wrapper` decides how it is marked off:

| `context_wrapper` | `{{ workflow.context.glossary }}` becomes |
| ----------------- | ----------------------------------------- |
| `xml` (default)   | `<glossary>`, the text, `</glossary>`     |
| `brackets`        | `[glossary]`, the text, `[/glossary]`     |
| `none`            | The text alone                            |

`{{ workflow.context.glossary.raw }}` gives the text alone whatever the wrapper.

### Send the text that was approved

The manager says yes to a refund whose question shows a letter. Two days later somebody edits `letter.txt`. A step that opens the file itself then sends a text nobody approved. Hand it the text through [`input_map`](input-map-and-templates.md#input_map) instead:

```yaml
workflow_context:
  letter: { source: { path: ./texts/letter.txt } }

steps:
  ask:
    description: Ask the manager.
    execution: auto
    trust: human_confirmed
    gate: { choices: [approve, refuse], message: 'Send this? {{ workflow.context.letter.raw }}' }
  pay:
    description: Pay, and send the letter.
    execution: auto
    depends_on: [ask]
    handler: pay
    input_map:
      letter: workflow.context.letter.raw
```

The question and the step get the same text: the one the file held when the run was started. In `input_map` the path ends in `.raw`. Added after version 0.51.0.

### Run the script, and send the file, that the run began with

A refund waits for the manager. Its step starts `refund.sh`, which uses `fees.sh` beside it, and sends `terms.pdf`. Somebody changes all three before the yes, and the refund is made with the new fee. List the folder and the file, and hand the step their place, with a path that ends in `.path`:

```yaml
workflow_context:
  scripts: { source: { path: ./scripts } }
  terms: { source: { path: ./terms.pdf } }

steps:
  # ask, as above
  pay:
    description: Pay, and send the terms.
    execution: auto
    depends_on: [ask]
    handler: pay
    input_map:
      scripts: workflow.context.scripts.path
      terms: workflow.context.terms.path
```

When a run is started, Realm copies the folder and the file into [`code/`](../environment-and-files.md) in its home folder. The step is handed the full path of the run's own copy, so `join(scripts, 'refund.sh')` starts the script as it was, with the `fees.sh` it had. The step is always handed the copy, also while your files are still the same, so a script that can't work from a copy fails at the first try. Added after version 0.51.0.

- **The copy has the name of your file or folder,** so a client sees `terms.pdf` on the attachment.
- **It can't be written to,** and a file in it can be started. Two things follow. A script that writes beside itself fails: hand it another folder to write in. And `cp` gives its copy the same protection, so a second `cp` to the same place fails. When Realm runs as root, the system doesn't hold a write back.
- **A folder is kept with every file in it,** except `__pycache__` and `.DS_Store`. A link to a place inside the folder stays a link; for one that leads out of it, what it leads to is copied. An empty folder is left out.
- **A JavaScript file in it finds only the packages in that folder,** not those in your project's `node_modules`: `import 'pdf-lib'` then fails with `Cannot find package`. List the folder that has its own `node_modules`, or let the step's own code do that work: [its packages are kept](../project-extensions.md#which-code-a-run-runs) with the project's code.
- **An entry can be used both ways:** `workflow.context.letter.raw` for a question or a step that needs the text, and `workflow.context.letter.path` for a step that sends the file. A folder has no text. In a prompt or a question `.path` is not a path Realm knows.
- **A file that isn't listed is today's,** also when a kept script opens it.
- **A script with a bug can be corrected for an open run.** Correct it, then `realm run move <run-id> --take scripts --force` gives that run today's folder. When the step fails, Realm prints the command. See [`realm run move`](../cli/realm-run-acting.md#move).

**Never list customer data.** The copies stay until the last run that needs them is gone: see [`code/`](../environment-and-files.md). Realm keeps no copy, and refuses the workflow, when an entry is or holds:

- a file `.env`, or one whose name begins with `.env.`, except `.env.example`, `.env.sample`, `.env.template` and `.env.dist`;
- a private key: the heading `-----BEGIN … PRIVATE KEY-----` with a key after it, in a file under 1 MB. Realm doesn't look for one in `node_modules` and `site-packages`, where packages have keys for their own tests;
- a SQLite database, except in those two;
- a folder `.git`.

The message names the file. Other passwords and other kinds of data are not recognised.

**The limit is 2 GB** for all entries of a workflow that a step is handed by `.path`, together. Realm reads each file once and then goes by its size and its times, so a start is slower only in a program that has not read the files yet, such as each `realm workflow run` in a terminal: 100 MB added 0.3 seconds on one machine, and 2 GB 6 seconds.

`realm agent`, `realm listen`, `realm workflow run`, `realm mcp` and `realm serve` keep files, and `realm workflow test` hands the step a copy too, in the same folder. `realm-mcp`, from the package `@sensigo/realm-mcp`, and a program that embeds Realm don't: there no run of such a workflow is started.

### A Python script and its packages

A refund's step starts a Python script that uses a package from the project's `.venv`. While the refund waits for the manager, somebody upgrades the package, and Python too. List the environment beside the scripts, and start the script with the environment's own `python`:

```yaml
workflow_context:
  scripts: { source: { path: ./scripts } }
  venv: { source: { path: ./.venv } }

steps:
  # ask, as above
  pay:
    description: Pay by the script.
    execution: auto
    depends_on: [ask]
    handler: pay
    input_map:
      scripts: workflow.context.scripts.path
      venv: workflow.context.venv.path
```

```js
execFileSync(join(venv, 'bin/python'), [join(scripts, 'refund.py')]);
```

The refund runs with the packages and the Python it began with. The same holds for a command of a package (`bin/<command>`), after `source bin/activate`, and for a script that starts another one with `sys.executable`. A folder counts as an environment when it has a `pyvenv.cfg`, also inside a listed folder. Added after version 0.51.0.

- **Python itself is kept when it is a portable one,** the kind that `uv` installs. All environments that use it share one copy of about 130 MB, which doesn't count for the limit. `realm workflow register` says it:

  ```text
  Kept with each run: scripts (1 file, 346 B), .venv (8213 files, 324.4 MB) with its Python 3.12.11
  ```

- **This machine's own Python is not kept,** such as `/usr/bin/python3` or Homebrew's: it is spread over the system. The packages are. An upgrade from 3.12 to 3.13 then stops the script, because its packages are not found; it never runs with other ones. `register` says so, with the command that changes it:

  ```text
  Python itself is not kept: .venv uses this machine's 3.12 (/usr/bin/python3.12), and an open run uses it as it is that day. To keep it too: uv venv --clear --managed-python --python 3.12 .venv, then install your packages again
  ```

  In a project with a `uv.lock` the command is `uv sync --managed-python --python 3.12`.

- **A package that is linked in is today's** (`pip install -e`, and your project's own package after `uv sync`). `register` names it: `Linked into .venv, so an open run uses today's: mine (/srv/shop/mine).` In a project with a `uv.lock` it adds the command that installs a copy, `uv sync --no-editable`; a later `uv sync` without that word links the package again.
- **The first start after a change of the environment waits for the copy:** 15 to 25 seconds for an environment with numpy, pandas, scipy, scikit-learn and matplotlib (8,200 files, 324 MB) on our machine, and 6 seconds after a change to one small package. Later starts reuse it. Whoever sends a webhook may give up before that; the run is started all the same, and the same event sent again gets the same run.
- **A conda environment is not kept right.** It has no `pyvenv.cfg`, so it is copied like any folder, and its commands lead back to the project's.
- **A Realm home with a space in its path:** the commands in `bin/` can't start from there, because their first line can't hold one. `bin/python` can.

### Programs on your machine

A refund's step makes the invoice's PDF by starting `wkhtmltopdf`. The refund waits three days for the manager, and the computer updates itself meanwhile. Then the invoice looks different, or the step fails, and nothing says why. List the program, and Realm says so:

```yaml
workflow_context:
  wkhtmltopdf: { source: { program: wkhtmltopdf, version: --version } }
```

```text
wkhtmltopdf is not the one this run began with on 22 Dec: it was replaced on 23 Dec (wkhtmltopdf 0.12.5 then, wkhtmltopdf 0.12.6 now).
```

**Realm only tells you.** It keeps no copy of the program, stops nothing because of it, and doesn't hand it to a step: the step starts it by its name, as before. Added after version 0.51.0.

- **`program` is a name,** looked for in the folders of `PATH` of the Realm that runs the steps, or a full path. A script of your project is a file: list it with `path`.
- **It goes by the file, not by its number.** Realm compares the content. An update often leaves the number as it was, and the line then ends with `(it still calls itself jq-1.7)`. The same file installed again is no change.
- **`version` starts the program.** It is the word that the program answers with its version: `--version`, `-version`, `version`, `-V` or `-v`. Any other word is refused, because it could make the program do something else. A program that answers to none of them can be listed without `version`: Realm still says when its file changes. The line has the first line of its answer with a number such as `1.7` in it. Realm starts it with that word alone, in the root folder `/`, for 3 seconds at most, once for each new file. Without `version` Realm never starts the program, and `realm workflow validate` and `register` never do.

Where you see it:

| Where                                                                                                         | When                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `realm workflow validate` and `register`                                                                      | The program isn't there. The workflow is registered all the same.                                                                                                      |
| Every way to start a run                                                                                      | The program isn't there: `wkhtmltopdf was not found from here (looked in /usr/bin, /bin).` The run starts, and a branch that doesn't need the program goes to its end. |
| `realm run inspect` and `get_run_state`, on a run that can still go on                                        | Each time, also while a question waits. The line begins `From here,`: an app you opened from the Dock can find another program than your terminal.                     |
| `realm run respond`, `realm run advance`, `realm workflow run`, `realm agent` and the replies to an assistant | Once, when it is first seen, and again when a step fails.                                                                                                              |

The run's record holds each program that was found, with the time, the place, the content's hash and the version. For a run that has ended, `realm run export <run-id>` writes them to a file: look for `program` under `workflow_context_added`, or under `workflow_context_snapshots` when nothing changed.

What is not noticed:

- **A library that the program uses.** Only the program's own file is compared.
- **A small start script in front of the real program.** With pyenv, asdf, mise or Volta, the `python` or `node` in `PATH` is one, and stays the same when the version behind it changes. Write the full path of the real program.
- **A question that is in Slack already** gets no line. `realm run inspect` has it.

**To keep a program the same for an open run,** give the project its own. A program inside an npm package is [kept with the project's code](../project-extensions.md#which-code-a-run-runs). One that is a single file can be put in a folder you list, and [handed to the step by its place](#run-the-script-and-send-the-file-that-the-run-began-with).

`realm-mcp`, from the package `@sensigo/realm-mcp`, and a program that embeds Realm say nothing of programs, and nor does `realm workflow test`.

### When the files are read

The files are read once for each run, when the run is started, and the text is kept with the run. Every prompt, question and step of that run uses the kept text, or the copy made at that moment. Up to version 0.51.0 they were read when the run's first step was executed.

- **Editing a file takes effect for the runs started after it**, without registering again. A run that is open keeps the text it was started with.
- **A newer version of the workflow can list more files.** A run that goes on with that version, by [`realm run move`](../cli/realm-run-acting.md#move) or with [`open_runs: follow`](top-level-fields.md#open_runs), reads the files it has not read yet, once: at the move, or before its next step. The texts and copies it has already stay as they were, also when the file or its path is another in the newer version. When the run has the text of an entry and the newer version hands a step its place, or the other way round, Realm makes the one from the other, never from today's file.
- **A run that was started by version 0.51.0 or earlier** and has executed no step yet reads the files before its first step, as [`realm workflow test`](../cli/realm-workflow.md#test) does.

### A file that cannot be read

**A step's `input_map` hands it over:** the file must be there, and must be text in UTF-8. An empty file is text; a PDF or an image is not. For a path that ends in `.path`, any file or folder will do of which Realm [keeps a copy](#run-the-script-and-send-the-file-that-the-run-began-with). `realm workflow validate`, `register` and every command that reads the workflow file refuse it:

```text
Invalid workflow: Step 'pay' is handed the text of 'letter' (workflow_context), but there is no such file: /srv/shop/texts/letter.txt
```

When the file goes missing after that, no run is started: `start_run` and `realm listen`, which go by the registered or loaded workflow, refuse with [`RESOURCE_FETCH_FAILED`](../error-codes.md), and the message names the file. `realm listen` answers the sender with status 500 and names the file in its log. When a run that is already open has to read a file its newer version lists, the step is refused before it is taken and nothing is recorded: `Nothing was run. Run <id> can go on when the file is there.`

A run's copy can be gone, because somebody deleted it from Realm's home folder. When your file or folder is still what it was, Realm makes the copy again and the step runs. Otherwise the step is refused before it is taken. It is never handed today's file unless you say so, with the command in the message:

```text
Step 'pay' is handed the place of 'scripts' (workflow_context), but this run's copy of it is no longer in Realm's folder: /home/me/.realm/code/6622…/scripts. Nothing was run. Run <id> can go on with today's: realm run move <id> --take scripts --force.
```

**Only prompts and questions use it:** nothing is refused. The run is started, the expression is left in the prompt as written, and the run's record keeps the error:

```json
"house.rules": {
  "content": "",
  "error": "ENOENT: no such file or directory, open '/srv/notes/rules.md'"
}
```

A question to a person that needs the text stops its step, with `GATE_MESSAGE_UNRESOLVABLE`.

### Rules

- A name may contain letters, digits, underscores and dots: `workflow_context entry 'my-notes' must match [\w.]+ (underscores and dots only — no hyphens)`.
- A name may not end in `.raw`: `workflow_context entry 'notes.raw' must not end with '.raw'`.
- `source.path` is required: `workflow_context.notes.source.path is required`. For a [program](#programs-on-your-machine), `source.program` stands in its place, and both together are refused.
- A `source.program` with a `/` in it must be a full path: `workflow_context.tool.source.program is 'bin/tool', which is neither a name nor a full path. List a script of the project as a file, with 'path: bin/tool'`. Beside `program`, any key but `version` is refused: `workflow_context.tool.source: unknown key 'versoin' — beside 'program' only 'version' is read. Did you mean 'version'?`
- A program has no text and no copy, so `workflow.context.<name>`, `.raw` and `.path` of its entry are refused in a prompt, a question and an `input_map`.
- A file named `schema.json` beside the workflow file is added as `workflow.context.schema`, unless you declare an entry of that name.
- When more than half of the agent steps' prompts include the same entry, `realm workflow validate` prints a note:

  ```text
  ⚠ workflow.context.glossary is referenced in 2 of 2 agent step prompts. If this context applies universally, that is intentional — otherwise consider whether all steps truly need it.
  ```

## `protocol`

`protocol` changes what `get_workflow_protocol` tells an assistant: `quick_start` replaces the opening instruction, and `rules` replaces the standard rules. See [Top-level fields](top-level-fields.md#protocol).

## See also

- [Top-level fields](top-level-fields.md)
- [Input maps, template expressions and filters](input-map-and-templates.md) covers the `{{ … }}` expressions used in prompts.
- [Adapters reference](../adapters.md)
- [`realm.yaml` reference](../deployment-manifest.md)
