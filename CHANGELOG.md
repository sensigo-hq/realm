# Changelog

All notable changes to this project are documented here.

---

## [Unreleased]

### Changed

- **Realm now asks for js-yaml 4.3.3 or later**, so that upgrading Realm also replaces an older one that a project's lock file holds.

### Fixed

- **A command that has done its work now always ends on Node 24.** A nightly job runs `realm agent`, and the refunds are paid. Now and then the command printed its last line and then never ended, so the job waited for ever. The cause is [a bug in Node](https://github.com/nodejs/node/issues/64274), which only Node 26.15.1 and later correct. Until then `realm`, `realm-mcp` and the process that runs a project's code start with two of Node's compilers switched off, as Node 22 has them. A command takes up to a tenth of a second longer. A program of your own that uses Realm's packages is not changed. If a command of an older version is stuck: [A command that doesn't end](docs/guides/operate-runs.md#a-command-that-doesnt-end).

## [0.52.0] — 2027-01-02

### Upgrading

This version holds a security fix: see Security, below.

**1. The store file moves to format version 4.** Stop every `realm listen`, `realm agent`, `realm serve` and MCP server (supervised ones too), run `realm db migrate` (it copies the store into `~/.realm-backups/` first and records the migrate there; a 0.51.0 home takes one step, a 0.50.0 home two, a 0.49.0 home three), then `realm db check`, then start them again. A 0.51 process still running when the file is migrated cannot use the store afterwards. `realm db migrate --to 3` steps a version-4 file back and drops the `workflow_checks` table — the record of which version's rules each stored copy passed or failed — and the `unsaved_tries` table. It also says how many runs that can still go on are no longer held to their workflow version: they follow the newest registered one again. It names the runs that were moved with a renamed step, because 0.51.0 would go on with them without that step's result, and the workflows that hand a step the text of a file, or the place of a file or a folder, because 0.51.0 hands the step nothing in its place.

**2. A value whose type is not the one its reference page gives it (`id: 5`, `idempotent: "yes"`), a tool server without `command` or with a `transport` other than `stdio`, is now refused by `realm workflow validate`, `register` and `watch`, as 0.51.0's warning said.** The line names the field, the type, what the file has and the line where the file has one. Most fields are checked; some, such as `gate.choices`, are not yet. Write the documented type (`id: "5"`) and register the file again. A copy registered before keeps running; `realm workflow validate --registered <id>` reports it as failing.

**3. A refusal that names no run's state no longer has `run_version`, as 0.51.0's warning `REALM-D002` said.** `start_run`, `start_run_batch`, `execute_step`, `advance_run`, `present_question`, `submit_human_response`, `append_trace` and `create_workflow` put `run_version: 0` on such a refusal — for example a run ID that does not exist, a workflow no longer registered, a project's code that does not load, or an argument refused before the step was tried. A new run is also at version 0, so the value said nothing. The field is now absent there, as it already was on a refusal from `get_run_state` or `abandon_run`, and the warning is gone. A program that reads `run_version` from every reply must allow for a refusal without it; read the version from an ok reply or from `basis`. A reply that carries a run's real version is unchanged, a new run's `0` included.

**4. An open run stays on its workflow version.** Registering a new version no longer changes runs that are already open: they end by the rules they began with. A `realm listen` that is running starts new runs on the version it read at its start. Up to 0.51.0 such a run took a newly registered version by itself; now a question you added is not asked until you restart `realm listen`. So restart it after you register; `register` says so. At `realm db migrate`, each run that can still go on, failed ones included, is held to the version that is current at that moment. A program that embeds Realm and reads a run's workflow by its id must read it with `getWorkflowForRun`: a step or an answer that brings another version is refused with `STATE_WORKFLOW_VERSION_MISMATCH`. To bring an open run to the newest version: `realm run move <run-id>`, which first shows what would change. An open run also keeps the project code it was started with, and the same command brings today's (see "A corrected code file reaches an open run only when you move it" under Added). If you corrected a workflow to get a stuck run going, there is one step more now: correct it, register it, `realm run move <run-id> --force`, then go on. The lines Realm prints for such a run name the command. To keep the old behaviour for a workflow, write `open_runs: follow` in its file and register it after the upgrade: the runs started from then on take every new version at their next step. A run that was already open stays held.

**5. A run exported with `realm run export` is now a version-6 file.** The field `unsaved_tries` is new; nothing a version-5 file held has changed. A program that checks `realm_export_version` for exactly 5 must accept 6. `realm run import` of 0.51.0 and earlier refuses the new file, so import it with this version, which reads 4 to 6. For people who work on Realm: the new shape of each recorded export is in `0.49.0/runs/08-pr-review.realm.after-roundtrip.json`, `0.49.0/runs/one-step.realm.after-roundtrip.json`, `0.50.0/runs/08-pr-review.realm.after-roundtrip.json`, `0.50.0/runs/one-step.realm.after-roundtrip.json`, `0.51.0/runs/08-pr-review.realm.after-roundtrip.json`, `0.51.0/runs/one-step.realm.after-roundtrip.json` under `packages/cli/src/corpus/`.

**6. A step with tools at OpenAI's own address is asked on `/v1/responses`.** It was `/v1/chat/completions`. An OpenAI API key that you limited to Chat Completions needs the write permission for Responses too; without it the step stops, and the line under its error says so. An `openai` package older than 4.87 has no Responses: there all stays as it was. Nothing changes in a workflow, nor at another address.

**7. A run uses the `.env` of its own project, not the one of the folder you stand in.** Nothing changes for a shop whose `.env` is in its project and that is started in that folder. A `.env` apart from the project, a `REALM_…` setting in a `.env`, a model's address there with the key in the shell, a proxy or a company certificate there, and a `DOTENV_CONFIG_PATH` without a full path need one step each: the table in [A run uses its own project's `.env`](docs/guides/upgrade.md#a-run-uses-its-own-projects-env) names it. A file that you name by its full path in `DOTENV_CONFIG_PATH` works exactly as before.

**8. Two things that worked before are now refused.** `realm listen` no longer starts when a step needs a model and its run would find no key for it: see [The API key](docs/reference/cli/realm-listen.md#the-api-key). `realm listen` and `realm agent` no longer start with a workflow file that keeps shared YAML under a top-level `defaults:`. Up to 0.51.0 they ran it with a warning, and `realm workflow validate` and `register` refused it already. That field now holds the workflow's model: rename yours to a name that starts with `x-`, such as `x-defaults`.

### Added

- **A step with tools works on OpenAI's current models.** Maria wants to return her lamp. The step looks up her order with one tool and pays the money back with another. On GPT-4.1 that worked; GPT-5.6 and the GPT-6 models refused the first request with `400 Function tools with reasoning_effort are not supported for gpt-6.2-sol in /v1/chat/completions`. Realm now asks a step with tools at OpenAI's own address (`api.openai.com` and its regional hosts) on `/v1/responses`, whatever the model. What the model thought between two tool calls goes back to it, encrypted as OpenAI sent it, and is recorded nowhere. Every such request says `store: false`, so OpenAI is asked not to keep the conversation. An answer that OpenAI did not finish is not used, and none of the tools it asks for is called. Another address is asked as before, byte for byte. See [Give an agent step tools](docs/guides/agent-tools.md).
- **A corrected code file reaches an open run only when you move it.** Refunds are waiting for the manager, and you save a new `pay.ts`. Up to 0.51.0 the manager's yes paid with whatever was in the folder that day, a half-finished edit included. Now each run keeps the code of your project that it was started with: the waiting refunds are paid by the code they began with, new ones by the new code, also from an AI app that has been open all along. When a refund fails on a bug that you have corrected since, the terminal and the assistant's reply say so before the way back, and give the command: `realm run move <run-id> --force` brings today's code, then `realm run resume` lets the step run again. A handler you add to `realm.yaml` reaches a blocked run the same way.
  - `realm run inspect` says which code a run has (`Code:`), `realm run move` which files differ, and `realm workflow register` how many open runs stay on earlier code.
  - A run also keeps the major version of Node it began on, for packages that are built for one: after you install Node 24, a refund that began on Node 22 is paid on Node 22, until you move it. Realm keeps that Node in `node/` in its home folder, 90 to 130 MB for each major version; the one that Debian and Ubuntu install can't be kept, and `realm workflow register` says so.
  - What the code opens by itself stays today's: a letter (hand it over through `workflow_context`, below, to send the approved one), a `.env`, the settings in `realm.yaml`. So does a program that a step starts, unless you list it (below). A project of more than 50,000 files or 500 MB of code is not kept, and `realm workflow register` says so.
  - The copies are in `code/` in Realm's home folder. One goes when no run needs it any more: by itself, at most once a day, and at every `realm run purge --force`. `realm db backup` does not take them, so back up that folder and `node/` too.
  - With `open_runs: follow` in the workflow file, open runs take today's code by themselves. Runs started before the upgrade have no copy and go on with the code in the folder. See [Which code a run runs](docs/reference/project-extensions.md#which-code-a-run-runs).
- **A step sends the letter that was approved.** The manager says yes to a refund whose question shows Maria's letter, and two days later somebody edits `letter.txt`. A step that opens the file sends a text nobody approved. A step's `input_map` can now read `workflow.context.letter.raw`: the text of a file listed under `workflow_context`, as it was when the run was started.
  - Those files are now read when a run is started, no longer at its first step. So the first prompt `start_run` returns has the text in it, where it had `{{ workflow.context.letter }}`, and an edit before the first step no longer reaches a run that is open.
  - When such a file is missing, or is a PDF, `realm workflow validate` and `register` refuse the workflow, and no run is started. A path without `.raw`, which prompts take, is refused wherever the file is read, `realm agent --workflow` included: the step would get nothing. A file only prompts and questions use is treated as before.
  - A newer version of the workflow can list another file: a run that is moved, or that follows, reads it once and keeps it. Up to 0.51.0 the model was sent `{{ workflow.context.<name> }}` in place of its text. See [Send the text that was approved](docs/reference/workflow/services-profiles-and-context.md#send-the-text-that-was-approved).
- **A step runs the script, and sends the PDF, that the run began with.** A refund waits for the manager. Its step starts `refund.sh`, which uses `fees.sh` beside it, and sends `terms.pdf`. Somebody changes all three before the yes, and the refund goes out with the new fee. List the folder and the file under `workflow_context`, and hand the step their place with `workflow.context.scripts.path` in its `input_map`: it is the place of the run's own copy, made when the run was started.
  - No copy is made, and the workflow is refused, when a listed folder holds a `.env`, a private key, a SQLite database or a `.git` folder, or when the files are over 2 GB together. When a copy is gone and the file has changed, the step is refused; it never gets today's file by itself.
  - A Python script: list the project's `.venv` too, and start the script with its `bin/python`. The run keeps its packages, and Python itself when it is a portable one, the kind `uv` installs. For the system's Python, and for a package that is linked in, `realm workflow register` says that they are not kept, and names the command that changes it. See [A Python script and its packages](docs/reference/workflow/services-profiles-and-context.md#a-python-script-and-its-packages).
  - A bug in the script: correct it, and `realm run move --take` gives an open run today's folder: `realm run move <run-id> --take scripts --force`. When a step fails and today's is different, the terminal and the assistant's reply name that command. A letter that a person was shown can't be taken: for a new one, start a new run.
  - `realm workflow register` says what each run keeps: `Kept with each run: letter.txt, scripts (2 files, 71 B)`.
  - The copies are in `code/` in Realm's home folder, beside those of the project's code, and go with the last run that needs them. They can't be written to: to delete that folder by hand, run `chmod -R u+w` on it first. See [Run the script, and send the file, that the run began with](docs/reference/workflow/services-profiles-and-context.md#run-the-script-and-send-the-file-that-the-run-began-with).
- **Realm says when a program on the machine has changed.** A step makes the invoice with `wkhtmltopdf`; the refund waits three days for a yes, and the computer updates itself meanwhile. List the program under `workflow_context` (`source: { program: wkhtmltopdf, version: --version }`), and the terminal, the assistant's reply and `realm run inspect` say it: `wkhtmltopdf is not the one this run began with on 22 Dec: it was replaced on 23 Dec (wkhtmltopdf 0.12.5 then, wkhtmltopdf 0.12.6 now).` They also say when it isn't there. Realm compares the content, because an update often leaves the number as it was, and the run's record holds which program it was, and since when. Realm starts it only to ask its version, and only with `--version`, `-version`, `version`, `-V` or `-v`; any other word is refused. It only tells you: nothing is stopped, and no program is kept. For people who embed Realm: `source.path` of a `WorkflowContextEntry` can now be absent, with `source.program` in its place, and a run's record has each look (`ProgramSeen`). See [Programs on your machine](docs/reference/workflow/services-profiles-and-context.md#programs-on-your-machine).
- For people who write a store or embed Realm: `CreateRunOptions` gains `workflowContext` (the texts for the new run) and `refuseNew` (an error to throw in place of writing a new run; a match is answered as before). `RunRecord`, `LoadBearingRunRecordField` and `MoveRunDelta` gain the texts read later: `workflow_context_added` on the first two, `workflow_context` on the third. `WorkflowContextSnapshot` gains `not_text`, and `kept`, the name of the run's copy. `RUN_STORE_FIDELITY_LAWS` gains `RECORD_KEEPS_WORKFLOW_CONTEXT`, and `WorkflowCheckNotRun` `input_texts`.
- For people who write a store or embed Realm: a run names its project code. `RunRecord` gains `project_code` (the new type `RunProjectCode`), `CreateRunOptions` `projectCode` and `LoadBearingRunRecordField` `project_code`. The testing package's `RUN_STORE_FIDELITY_LAWS` gains `RECORD_KEEPS_PROJECT_CODE`. A `move_run` can bring other code: `MoveRunDelta` and `RunMove` have `project_code` too, and `taken`, the names of the listed files it brought. `ExtensionIdentityEntry` gains `project_code`, the name of that code. The facts of `capability_missing` (in `FactsByCode`) gain `keeps_code`, for a run that a handler added to the project reaches only by a move. The handle of `openRealmHome` gains `runsWithKeptCode` (`RunWithKeptCode`).
- **A program that embeds Realm can give each run its own code.** The `registryProvider` of `RealmMcpServerOptions` gets a second argument, `forRun`: `run` is the run whose steps the registry is for, and without it the registry is for runs about to be created. With `reading`, only the names it holds are looked at. A provider that leaves it out works as before.
- **A step can name its model, and a workflow the model of its other steps.** In a refund workflow, `defaults: {model: claude-sonnet-5-5}` at the top of the file and `model: claude-haiku-5-5` on the step that sorts Maria's e-mail: that step runs on Haiku, and the one that writes to her, which names none, on Sonnet. `openai:gpt-6.2` names a model with its vendor. A step's own `model` wins over the run's `--model`, which wins over `defaults.model`. A value that can't be a model is refused when the file is loaded, and so is `model` on a step that asks no model. Under MCP the assistant's own model does every step, as before; `create_workflow` now says so when it leaves out a `model` that an assistant put on a step. `realm agent` prints which step runs on which model when it starts, needs `--model` only when an agent step is left without one, and refuses a model it can't use before anything is written or sent. Before the first step it also asks the vendor about each model, by name only (where OpenAI's list doesn't have the name, or the model's end has passed, also OpenAI's chat, with the two words `Say yes.`, for a few tokens): one the vendor doesn't have is refused with nothing spent on the steps before it, and one whose end is announced gets a warning with the day and the steps that will fail. `realm listen` asks the same at its start and once a day; it starts on the workflow's models too, without `--model`, and says at its start, not at Maria's first e-mail, when a step has none; and the `realm agent` commands Realm prints ask for a model only when a step still to come needs one. Weeks later `realm run inspect` still says which model a step was sent to and why that one (`Model: claude-sonnet-5-5 (the workflow's default)`), and `get_run_state` gives it as `model_choice`. An open run keeps its models until it is moved; `realm run move` shows which steps would get another one. A start without any model now also says that the workflow can name one, and a workflow file that doesn't load is named before a missing `--model`. A file that keeps shared YAML under `defaults:` is now refused: rename that field to one that starts with `x-`. The `cache:` lines of `realm workflow validate`, `register` and `watch` judge each step by its own model's minimum, no longer all of them by `--model`. If you wrote your own provider module (`--provider-module`): it is given each step's model as `opts.model`, and returns `stepModel: true` from `capabilities()` when it uses it. Without that, a run whose steps ask for different models is refused, and one that asks for a single model starts with a warning; a workflow that names no model runs as before. See [Your own provider](docs/reference/cli/realm-agent.md#your-own-provider). Library: `StepDefinition` has `model`, `WorkflowDefinition` `defaults` (the new type `WorkflowDefaults`), `EvidenceSnapshot` and `DriveFailureRecord` `model_choice` (the new type `ModelChoice`), and `StepMeta` `modelChoice`; the store kit's law `RECORD_KEEPS_MODEL_ATTEMPTS` holds a store to keeping `model_choice` too. In `@sensigo/realm-cli/agent`, `LlmProvider` and `ToolCapableLlmProvider` give their calls `model`, and `ProviderCapabilities` has `stepModel`. See [`model`](docs/reference/workflow/step-fields.md#model).
- **`realm.yaml` says which model a step really goes to, without a word changed in the workflow.** A shop takes over a refund workflow written for Anthropic. It wants the answers to Maria written by OpenAI, and her e-mail sorted on its own machine. One line does each under `runner.models`: `claude-sonnet-4-6: openai:gpt-6.1`, and `claude-haiku-5-5: local_small`, where `local_small` is a name with a `provider`, a `model`, and an `address` and `key` of its own. `realm agent` prints where each step goes and what was replaced, and `realm run inspect` still says so weeks later. For programs, `ModelChoice` gains `replaced`, and a name's own address has the vendor `name:<name>`.
  - None of your OpenAI or Anthropic keys, headers or logins goes to a name's own address, and a redirect there is not followed.
  - A workflow can't send data to a vendor you didn't choose. One run can now use both vendors, when a line sends a model there, or when `runner.vendors` lists both. Once that list is written, only the vendors in it receive data.
  - With both `OPENAI_API_KEY` and `ANTHROPIC_API_KEY` set, a `realm.yaml` that sends models to a vendor needs `--provider`, or models written with their vendor. Without such a line OpenAI is taken, as before.
  - `realm listen` judges its workflows by these lines, each project's by its own file. At its start it says where the steps go, and it refuses to start when a run could not go there. It reads `realm.yaml` again at its daily check, and says when the models are others, or when every run would now be refused.
  - `realm workflow validate`, `register` and `watch` say when `realm agent` would refuse every run in this project, for example a step with `model: sonnet` where nobody defined `sonnet`. The file stays valid; with `--strict` it counts as a warning. `validate --json` has the reasons in `runs_refused`. Their `cache:` lines judge the model a step is really sent to, and say when `realm.yaml` brought it.
  - The shop likes the refund workflow, but wants the answer to Maria from a better model. A line under `runner.steps` in `realm.yaml` changes that one step: `steps: { refund: { answer: claude-opus-5-5 } }`. It wins over what the step, `--model` and `runner.models` say. A line for a step that the workflow doesn't have stops nothing; `realm agent`, `realm listen` and `realm workflow validate` say it, with the step you may have meant. For programs, `ModelChoice.source` gains `runner_step`.
  - Version 0.51.0 refuses a `realm.yaml` that has `runner.models`, `runner.steps` or `runner.vendors`: remove them before you go back to it. See [`runner`](docs/reference/deployment-manifest.md#runner) and [Use another model without editing the workflow](docs/guides/realm-agent.md#use-another-model-without-editing-the-workflow).
- **Try another model for one run, without writing it down first.** You want to see what Maria's refund looks like on GPT-6.1. `realm agent --bind claude-sonnet-4-6=openai:gpt-6.1` sends the steps that ask for Sonnet 4.6 there, `--force-model openai:gpt-6.1` sends every step there, and the next run is as before. Neither goes past the list under `runner.vendors`; `--allow-vendor openai` does, for that run.
  - The new options are `realm agent --bind`, `realm agent --force-model` and `realm agent --allow-vendor`.
  - When the run stops, the command that is printed to go on with it has the same options. `realm run inspect` says which option brought a model, and what it replaced. A `--bind` for a model that no step asks for is refused, with the models they do ask for.
  - Whoever goes on with a run on another model than before is told: `Before, the steps that name no model went to claude-sonnet-5-5 at Anthropic. Now they go to gpt-6.1 at OpenAI (answer, log).`
  - `--model` given twice is now refused, by `realm agent` and by `realm listen`; before, the last one counted in silence. The refusal of a step that asks for a vendor the run may not send to now names `--allow-vendor`.
  - For programs, `ModelChoice` gains `replaced_by` (`realm_yaml` or `bind`), and its `source` can be `force_model`. See [Try another model for one run](docs/guides/realm-agent.md#try-another-model-for-one-run).
- **A step can say how hard its model thinks.** Sorting Maria's e-mail needs no long thinking, deciding on her money does. Write `effort: low` beside the model of the first step and `effort: high` on the other. In our own measurement short replies written by Sonnet 5.5 at `low` cost 37% less, with no difference we could find. `effort` can also stand beside `defaults.model` and in the block of a name in `realm.yaml`. A step without it is asked as before.
  - It can be `low`, `medium`, `high`, `xhigh` or `max`. The two highest are for the step where a wrong answer costs money: they cost more and can take many minutes. A request at these two has an hour in place of ten minutes, unless a limit is named.
  - A Claude model sends its answer at `xhigh` and `max` in parts. Realm uses it only when the last part has come. One that breaks off is asked for again, so a refund is never paid from half an answer.
  - An effort belongs to the model it was written with. When `realm.yaml` or an option of the run puts another model there, it isn't sent, and the start says so: `Effort low is not sent for sort: realm.yaml sends it to gpt-6.1, …`.
  - Some models take none, `claude-haiku-4-5` for example. Where the step names both, the run is refused before anything is sent. For a step with `model: openai:gpt-4.1`, `realm workflow validate` says it too. Others don't take every one: Claude Sonnet 4.6 has no `xhigh`. That is refused the same way; where the model comes from somewhere else, the step gets the highest one below it, and the start says so.
  - `realm agent --effort low` (`realm listen --effort` for all of its runs) is for the steps that name neither a model nor an effort. The command that is printed to go on with a run repeats it. The new options are `realm agent --effort` and `realm listen --effort`.
  - `realm run move` shows which steps still to come would think harder or less hard, and `realm run inspect` what was asked and what was sent.
  - A provider module gets the effort as `opts.effort`, and returns `stepEffort: true` when it uses it. See [How hard a model thinks](docs/guides/realm-agent.md#how-hard-a-model-thinks).
- For programs that read a run's record, and for people who write a store: `ModelChoice` gains `effort` (the new type `ModelEffort`), what was asked for a step and what went to its model. `UsageRecord` and `CacheReference` gain `effort`, the word one request carried. The testing package's `runStoreFidelityContract` checks that a store keeps them.
- **A workflow in which no step calls a model runs without a model provider key.** A webhook that only writes a ticket down needed `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, and every run was refused without one. `realm agent` now looks for the key, and the model, only when an agent step is still to come, and `realm listen` starts such runs the same way. A run that is moved, while it waits, to a version with an agent step stops there with a message about the key (#680).
- **Realm remembers which version's rules each registered copy passed or failed.** `realm workflow register` (and `watch`) and `realm workflow validate --registered` record the verdict beside the stored copy — never in its text, so an unchanged file stays one text; `realm workflow list` shows the standing in a `CHECKED` column (`passes 0.52.0`; `fails 0.52.0`, with the refusal's first line on a ⚠ line; `0.52.0, not 0.53.0`; `no record`) and in `--json` as `check`; the MCP `list_workflows` entries carry the same `check`. A copy that fails today's rules keeps running as registered until you register it again; a copy `create_workflow` made is recorded with the checks that cannot run for it named. The record is store format 4's `workflow_checks` table, append-only; `recordCheck` and `listChecks` on `WorkflowRegistrar` (optional there, required on `RealmWorkflowRegistrar`) carry it, with the new types `WorkflowCheck`, `RecordedWorkflowCheck` and `WorkflowCheckNotRun` — a registry without them keeps no record. `JsonWorkflowStore`, the JSON file store a Realm home refuses, keeps no such record and is now typed as a plain `WorkflowRegistrar`; `list_workflows` on a registry without the members gives `check: null`.
- **A run records the workflow text it was created from, and each history entry the text it was made with.** A run started from a file that was never registered keeps its text too. `RunRecord` gains `definition` (`hash`, `origin` and `at`) and `EvidenceSnapshot` `definition_hash`; `ErrorCode` and `LOAD_ERROR_CODES` gain `STATE_WORKFLOW_VERSION_MISMATCH`, and `getWorkflowForRun` reads the text the run is held to. For people who write a store: `CreateRunOptions` gains `definition`, a store that declares `LoadBearingRunRecordField` `'definition'` calls `holdWorkflowVersion` in `claimStep` and `settleStep`, the store kit gains the law `RECORD_KEEPS_WORKFLOW_VERSION`, and a `WorkflowRegistrar` can give back a stored text by its hash (`getVersion`, optional).
- **`realm run move` brings an open run to the newest version of its workflow.** `realm run move <run-id>` shows what would change and writes nothing; `realm run move --force` moves it; `realm run move --workflow` takes every open run of a workflow. Finished steps and an open question stay as they are; the steps still to come follow the newest version. A run that does not fit is left as it was, with the reason: its question is gone, a step is being worked on, a step that already ran is gone (`realm run move --renamed` says that it has a new name, `realm run move --dropped` that it was removed), an input is missing, or a cleanup step it owes is gone. A failed run can be moved by its ID and then resumed. `realm run move --help` lists the options.
- **`realm run move --renamed` takes a run along when a step has a new name.** Someone renames `pay` to `pay_refund` while refunds are open. `realm run move --workflow refund --renamed pay=pay_refund` shows, for each run, what the new name means there: a payment that was made is not made again, one that failed waits for `realm run resume`, and an open question stays open, in Slack too. `realm run inspect` names both, `pay_refund` with `(then named pay)`. Without the option such a run is refused, and the refusal names it.
- **A program that embeds Realm can move an open or failed run to another version of its workflow.** `settleStep` takes a new kind of change, `move_run` (`MoveRunDelta`, in `SettlementDelta`), with the version to move to as its definition: finished steps and an open question stay as they are, the steps still to come follow the new version, and a run with nothing left to do ends. The run records each move in `moves` (`RunMove`) and names it as its `definition`'s `origin`, `move`. Whether a run fits the new version is for the program to judge first. A `realm agent` that is driving the run goes on with the new version, its Slack listener and its deadline timer too. For people who write a store: pass the change's kind to `holdWorkflowVersion` as `change`, keep `moves` if you declare `definition`, and the store kit's law `RECORD_KEEPS_WORKFLOW_VERSION` checks both.
- For people who write a store or embed Realm: a `move_run` change can carry `renamed`, the steps that have a new name in the version it brings, the old name first. The run's own fields then use the new names; its history keeps the old ones, and `RunMove` keeps `renamed` with `entries_before` and `failures_before`, how many history entries and drive failures the run had then. The new export `evidenceToday` gives a run's history with the name each step has today, also when a later step took the old name again. `driveFailuresToday`, `stepMeantBy` and `settledStepOf` are new beside it. `MemoryRowsInput` and the testing package's `EarlierRun` gain `moves`, and the store kit's `RUN_STORE_FIDELITY_LAWS` gains `MOVE_RENAMES_STEPS`. A store that keeps anything else by step name renames it in the same write.
- **Realm's way out for a stuck run names the move.** The commands and the MCP replies that tell someone to correct a workflow and register it again now add `realm run move <run-id> --force` for a run that stays on an earlier version; for any other run they read as before. This covers a step refused for its `trust`, a precondition or its input, a copy that must be registered again, and the refusals of `check_quotes` and an async schema. A step blocked because its handler or adapter is missing gets one line more, for a name the workflow has wrong. `realm run resume` says when the run goes on with an earlier version than the newest. For programs: `WAY_VERBS` gains `move`, `WayOn` its `MoveWay`, `UNAVAILABLE_CODES` the verb among the remedies, and `get_run_state` shows it under `elsewhere`. When the newest version names another handler or adapter for a step, a move (`move_run`) removes the run's record that the step could not run for want of the old one.
- **`realm workflow register` says how many open runs stay on an earlier version,** when the latest of them last changed, and the command that shows what moving them would change. `realm workflow watch` says it again only when the number has changed.
- **`open_runs` in `workflow.yaml` decides what a new version does to runs that are already open.** `stay`, the default, keeps them on the version they began with; `follow` gives them the newest one at their next step. Realm reads it when a run starts and keeps it on the run (`definition.follows`); `WorkflowDefinition` has the field too. `realm run move` has nothing to do for such a run and says so, and `realm workflow register` does not count it. The store's step to format 4 marks the open runs of a workflow that says `follow` already, and the step back keeps that mark.
- **`realm run inspect` says which version of its workflow a run is on.** A `Version:` line names the copy by its number in the store and when it was registered, and the newest copy when that is another. One line follows for each time the run was moved. A history entry whose step ran with another version says which (`with copy 1`).
- A `WorkflowRegistrar` can say when the store first kept a text and each time it was registered (`describeVersion`, optional, which gives a `WorkflowVersionPlace`). `realm run inspect` prints its `Version:` line only on a store that has it.
- For people who write a store: a `RunStore` can keep what the tries of an agent step had already done before their result was saved, in `unsavedTries` (optional, and beta: it may still change). An `UnsavedTryStore` adds or replaces a try (`UnsavedTryRequest`: its tool calls, each an `UnsavedToolCall`, and the text of its model requests), answers with an `UnsavedTryResult`, reads a run's tries (`UnsavedTry`) and clears one; it keeps at most five per step, never writes the run, and its rows go when the run is purged. The store kit gains the laws in `UNSAVED_TRIES_LAWS`, run by `unsavedTriesContract` (`UnsavedTriesLaw`, `UnsavedTriesContractAdapter`, `UnsavedTriesContractCase`). `InMemoryStore` keeps them, unless it is built with `unsavedTries: null`, and so does the SQLite store, in the `unsaved_tries` table, new in store format 4; `realm db check` reads it. `realm agent` writes it.
- **The next `realm agent` says which tools a cut step had called.** Maria's step sent her refund, and then the model was overloaded, someone pressed Ctrl+C or the machine died. Realm now keeps what the step had done while it works, so the next drive names `send_refund` before it runs the step again. `realm run inspect` shows it whenever you ask, under `Tries that are not on the record`: each tool the try had called and whether it answered; with `--verbose`, the text of its model requests. `realm run export` writes the same in the new field `unsaved_tries`; `realm run import` does not take these tries in, and says so. See [`realm agent`](docs/reference/cli/realm-agent.md#what-it-prints) and [`realm run inspect`](docs/reference/cli/realm-run-reading.md#a-try-that-is-not-on-the-record).
- `workflow.schema.json` now requires a tool server's `command` and allows only `stdio` as its `transport`, as the loader does.
- **A step waits for an overloaded model instead of being given up.** Maria asks for her money back, and Anthropic is overloaded for forty minutes. Up to 0.51.0 Realm tried three times in a second and a half, gave the step up, and somebody had to start the run again. With `runner: { wait_for_model: 1h }` in `realm.yaml`, `realm agent` and the runs of `realm listen` wait, say so, and ask the same model again until it answers or the hour is over; never another model. Meanwhile `realm run inspect`, `realm run list` and `get_run_state` show that the step waits, since when and until when. Without the line nothing changes. Version 0.51.0 and earlier refuse a `realm.yaml` that has it. See [Wait for an overloaded model](docs/reference/workflow/retry-and-timeouts.md#wait-for-an-overloaded-model).
  - For programs that read a run's record: `exhausted_by` of a `ModelAttempt` can now be `wait_limit`, and `MODEL_ATTEMPT_EXHAUSTED_BY_WORDS` lists its words. A `ClaimRecord` can carry `model_wait` (`ClaimModelWait`: `since`, `until`, `error_class`, `status`), true only while the claim's lease is held; `get_run_state` has it in `step_claims`.
  - For people who write a store: the store kit's `runStoreFidelityContract` gains the law `CLAIM_KEEPS_MODEL_WAIT`.
- **When `realm agent` gives a step back, it prints the command that goes on:** `The run stays open. Go on with: realm agent --run-id …`, with the flags of this drive.
- **`realm trust`: use a shop's settings from wherever you start it.** Maria's shop has its settings in `/srv/shop/.env`. Started in that folder, a run has them. Started elsewhere it says which names it doesn't have: `Not used: /srv/shop/.env (PAY_URL, PAY_KEY), because Realm wasn't started in its folder.` At a terminal Realm asks once whether to use them from anywhere, and keeps your yes or no. `realm trust <folders>` asks about one or more folders at any time, `realm trust --list` shows the answers, and `realm trust --forget` takes one back (`realm trust --help`). See [`realm trust`](docs/reference/cli/realm-trust.md).

### Changed

- **A run uses its own shop's settings, wherever it is started.** The assistant is open in shop B's folder, and Maria's order is of shop A. Realm read the `.env` of the folder it stood in, so shop A's refund was paid at shop B's bank. Now a run uses the `.env` of the project whose workflow runs: when Realm is started in its folder, as before, and from anywhere once you said yes to it (`realm trust`, above). A `.env` of another project, or of none, isn't used, and a line says so.
  - `realm listen` and `realm serve` don't start in a folder whose `.env` belongs to none of their workflows. One `realm listen` for two shops gives each run its own shop's file.
  - One `realm mcp`, `realm serve` or `realm run drain` pays the refunds of several shops, each at its own bank, also at the same time. The code of a shop whose `.env` has other values than the first one's runs in a process of its own, so that shop's first step takes about half a second longer and needs about 140 MB of memory. A server with one shop works as before.
  - An assistant is told, in the `warnings` of the reply that starts or goes on with a run, when a shop's `.env` isn't used, also when the shop's code can't be loaded without it. A yes given with `realm trust` counts from the next call on, without a restart of the server. A program that embeds the server can do the same with `noticesFor` of `RealmMcpServerOptions` (beta).
  - Realm's own settings (`REALM_…`), `HOME`, `NODE_OPTIONS` and `NODE_TLS_REJECT_UNAUTHORIZED` are no longer taken from a `.env` that Realm finds, and the programs that Realm starts no longer get its values.
  - An address for the model (`ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`) in such a file is used only with the key from the same file. Before the first request a line says where the prompts go when that isn't the vendor itself. See [the `.env` file](docs/reference/environment-and-files.md#the-env-file-in-the-current-folder).
- **`realm listen` doesn't start without the model key that its runs need.** Maria sends a lamp back, and the shop's form calls a webhook. Without a key `realm listen` took her request in, and the run stopped until somebody drove it. Now it says so at its start, and nothing is started: `Error: workflow 'returns': no API key, so each of its runs would be refused. Set ANTHROPIC_API_KEY or OPENAI_API_KEY here, or in /srv/shop/.env.` It looks where the runs will look, so a key that stands only in the `.env` of the workflow's folder is enough. The same for a key of the wrong vendor, and for a `key` in `realm.yaml` whose secret isn't found. A workflow in which no step needs a model starts without a key, and a `realm listen` that runs is never stopped by this. See [The API key](docs/reference/cli/realm-listen.md#the-api-key) (#644).
- **Homebrew's folders are no longer hidden.** On a Mac, `brew shellenv` sets `HOMEBREW_PREFIX`, `HOMEBREW_CELLAR` and `HOMEBREW_REPOSITORY` to folders such as `/opt/homebrew`. A log, a message in Slack and an assistant's reply had `[REDACTED]/bin/git` in place of `/opt/homebrew/bin/git`, as for any environment value. These three now show. Every other `HOMEBREW_` value stays hidden, such as `HOMEBREW_GITHUB_API_TOKEN`; so does a value that another variable holds too, and in a log the home folder when Homebrew is under it.
- **`realm workflow run` and `realm agent` no longer tell you to register the workflow first.** For a workflow started from its file they stopped with a `First: realm workflow register <path>` line above the command that goes on. The run keeps the file's text, so the command works without it; the line is printed only when that text cannot be read.
- **`tools` with text in place of a list gets a warning, `TOOLS_NOT_A_LIST`.** You write `tools: shop:get_order` for a step that uses one tool. `realm workflow validate` said `Valid`, and `realm agent` then stopped with `Step tool 's' references unknown MCP server 's'`. Now the warning shows what to write: `tools: [shop:get_order]`. A number or a map there gets it too. `--strict` fails on it, and from 0.53.0 on `validate`, `register` and `watch` refuse it. The code is new in the library's `WarningCode`.
- When a tool call passes its `tool_timeout`, or the tool's server stops during the call, the model is now also told `It may still have run: check before calling it again.` Realm stops waiting for the tool; it does not stop the tool.

### Fixed

- **A model may take as long as you give it.** Claude thinks for six minutes about Maria's refund, and Realm gives a request ten. The answer never arrived: Node's own HTTP client hung up after five minutes, whatever `--llm-timeout` or `llm_timeout_seconds` said, the request was made twice more, and the step failed after 15 minutes with `Request timed out.` It was so in every version up to 0.51.0. Now only Realm's limit counts, 600 seconds unless you set another. A proxy from the environment (`NODE_USE_ENV_PROXY=1`) is used as before. There is nothing to change.
- **A refused answer is corrected also when something else wrote on the run meanwhile.** The model's answer for Maria's refund lacks the amount. `realm agent` sends it back with the reason, up to `--schema-retries` times. It did not when anything had been written on the run since it asked, such as the result of a step beside it: the drive failed at the first bad answer. Now it corrects the answer as long as the step is still its own.
- **A `tool_timeout` above 60 seconds works.** A step with `tool_timeout: 120` calls a report tool that needs 90 seconds. The call ended after 60 seconds with `MCP error -32001: Request timed out`, and the model never got the report. Now the tool has the 120 seconds that the step gives it.
- **A model's answer that was cut off is no longer acted on.** The model is writing the call "refund Maria 40 EUR, order 1187" and reaches its length limit after her name. `realm agent` could call the refund tool with what had arrived: Maria, and no amount. Now it calls none of the tools of that answer, does not use the answer even when it can be read, and the step says that it was cut off and what to do. The same holds when the model refused, or when the conversation no longer fits it. A step with tools used to ask again up to its `max_tool_calls` after a refusal; it now stops at once, and `on_model_failure` applies.
- **Something left empty in a workflow file gets a clear line instead of a crash.** You take the last tool out of Maria's refund step and leave `tools:` standing. `realm workflow validate` stopped with `Cannot read properties of null (reading 'length')`, and so did `realm workflow register`, after it had registered the file, and `realm agent` with Anthropic. Now `tools:` with nothing behind it means no tools, as `tools: []` does. A step, `workflow_context` or the `source` of one of its entries, an entry of `mcp_servers`, or something in a template that a step uses can be left empty just as easily: Realm now says where it stands and what belongs there, and so it does for an entry of `tools` that is not text (#1437).

### Security

- **`@sensigo/realm-cli` before 0.52.0** — one advisory, [GHSA-4m6r-x5v9-3h93](https://github.com/sensigo-hq/realm/security/advisories/GHSA-4m6r-x5v9-3h93). Upgrade to 0.52.0; the advisory gives the details.
- **A YAML file made to do harm can no longer use up the memory of the `realm` that reads it.** With js-yaml 4.3.2 or earlier, the package Realm reads YAML with, a text of about 1 MB made for it could end the program ([GHSA-2xrw-5p2q-h55j](https://github.com/advisories/GHSA-2xrw-5p2q-h55j), high). Realm's commands and servers read YAML only from files on your machine: a workflow's file, its `realm.yaml`, a file of prices and the cases of `realm workflow test`. So the harm could only come in a file that somebody else wrote, such as a sample you try; what a webhook or an assistant sends is never read as YAML. A new install has a corrected version (4.3.3 or later), and so has a global install once you upgrade it. A project that depends on `@sensigo/realm` itself can keep the old one in its lock file: run `npm update js-yaml` there. `npm ls js-yaml` shows which one you have (add `-g` for a global install).

## [0.51.0] — 2026-12-26

### Upgrading

**1. The store file moves to format version 3.** Stop every `realm listen`, `realm agent`, `realm serve` and MCP server (supervised ones too), run `realm db migrate` (it copies the store into `~/.realm-backups/` first and records the migrate there; a 0.50.0 home takes one step, a 0.49.0 home two), then `realm db check`, then start them again. A 0.50 process still running when the file is migrated cannot use the store afterwards. `realm db migrate --to 2` steps a version-3 file back and drops the callback tables, the memory tables and the reservations.

**2. The record of a run now keeps the text of each model call.** Under `realm agent` and `realm listen`, a step's entry keeps what Realm sent to the model and what came back, so a customer's email in a prompt is now in the store, in its backups and in what `realm run export` writes. Secret values Realm knows are replaced by `[REDACTED]`. To keep no text, start with `--no-record-model-text`. `realm run purge` deletes a run's texts with the run; a backup made before keeps them.

**3. `realm agent` and `realm listen` go on after a failed step.** A step that runs on the failure, and other branches, now run in the same drive; before, they waited for a second `realm agent --run-id`. If you counted on that pause, add a step with a question (`trust: human_confirmed`) before the one that must not run by itself: a question on that step itself opens only after its work is done. The exit code is still 1 when a step failed.

**4. On MCP, an answer now runs the `auto` steps after it.** When `submit_human_response` passes back the `claim_token`, the steps that follow run in the same call, until a question, an agent step, a failure or the end of the run. A program that called `advance_run` after each answer can keep doing so.

**5. `retry` on an agent step now takes effect under `realm agent` and `realm listen`.** A step that declares it is tried up to `max_attempts` times per model request (once when `max_attempts` is absent) on a failure another try can fix (a 408, 409, 429 or 5xx, a timeout or a lost connection), in place of the model client's own up to 3 tries. Between tries it waits as its block says, or as long as the provider asks within the step's time limit; when the provider asks for longer, the drive stops at once and the run stays open, as after any failed model call. A strict request answered "503 grammar compilation unavailable" is sent without strict after one try, where the model client tried it up to 3 times with strict first. A step without `retry` is unchanged. To keep today's count, write `max_attempts: 3`; to keep today's behaviour exactly, remove the block. For one release, `realm workflow validate` names each agent step whose `retry` asks for fewer than 3 tries.

**6. Loops and conditions in a text now run (`{% for %}` and `{% if %}`).** In an approval question and in `display` every such tag is Realm's. In a prompt or a gated step's instructions a block runs when it names a path that starts with `context`, `run` or `workflow`, or stands inside a loop that does; any other is sent as written, as before. `register`, `watch` and `validate` refuse a tag of Realm's that can't run, in any of these texts. A copy already registered follows the same rules from the first run after the upgrade, without registering it again. In such a copy, an approval question with a `{% for %}` or `{% if %}` that can't run doesn't open: the step is refused with `GATE_MESSAGE_UNRESOLVABLE`. The step's own work is already done by then, so correct the file and look at what the step did before you free it. Any other `{% … %}` tag in such a question, such as `{% set %}`, is shown as written; in a file it is refused. Run `realm workflow validate` on each file, or `realm workflow validate --registered <id>` on each stored workflow.

**7. `check_quotes` finds fewer quotes, on purpose.** Some quotes it found before are now `not_found`: one that stops inside a word such as `CAN'T` or a number such as `1´000`, and one that skips with `…` over a blank line into the middle of a sentence. A workflow that stops on a quote that isn't found can stop more often. The step's warning names each such quote, and for a skip over a blank line it says to quote each part separately.

**8. An `id` that contains `/` now gets a warning (`ID_RESERVED_CHARACTER`, new in the library's `WarningCode`), and a later release will refuse it.** Realm keeps `/` for a project's name in front of a workflow's. Use another character, such as `-`. Under the new id the workflow starts fresh: open runs and saved memory stay with the old one. A copy already registered keeps running.

**9. A value whose type is not the one its reference page gives it (`id: 5`, `idempotent: "yes"`), a tool server without `command` or with a `transport` other than `stdio`, now gets a warning that names the line and the release that will refuse it, 0.52.0.** Write the documented type — quote a number meant as text (`id: "5"`).

**10. `realm run reclaim` can ask for one more option.** When the step's claim may still be alive, it now wants `--claimed-at <stamp>` too, and prints the whole command to run. A script that frees steps has to read that command. A wrong or outdated stamp, or a step name the workflow does not have, exits 1; when there is nothing to free it still exits 0. `realm run reclaim --all --force` asks for nothing more, but it frees only steps declared `idempotent: true` whose claim is past its deadline or whose program no longer holds it.

**11. `realm run advance` exits 1 when every step it waits on is held by a claim whose deadline has passed (it exited 0). On exit 1, `realm run reclaim <run-id>` lists each held step's command.**

**12. Two replies changed their action word.** On MCP, `agent_action` is `report_to_user` and `until` is never a past held deadline when every blocker is a step past its deadline. Before, it said `await`, with an `until` in the past. A program that waited now tells a person, who can free the step with `realm run reclaim`. And `advance_run` (and `advanceRun` in the library) on a run that had already ended now returns `agent_action` / `intrinsic_action` `stop` (it had none). A program can stop there: the run is over.

**13. `run_version: 0` on a refusal that names no run's state is going away in 0.52.0.** `start_run`, `start_run_batch`, `execute_step`, `advance_run`, `present_question`, `submit_human_response` and `append_trace` put `run_version: 0` on a refusal that names no run's state — such as a run id that does not exist, a workflow no longer registered, or a call refused before any run was read — as do the argument refusals and `create_workflow`'s refusal envelope; a new run is also at version 0, so the value says nothing. From this release the MCP server says so once per process (`Warning: [REALM-D002] …`, on its error output and, over the stdio MCP server, as the protocol's warning notification); in 0.52.0 the field leaves those refusals, as it already does on `get_run_state`'s and `abandon_run`'s. Read the version from an ok reply or from `basis`. Nothing in any reply changes in this release.

### Added

- **Loops and conditions run in a text.** In a step's prompt, a gated step's instructions, an approval question and `display`, `{% for x in <path> %} … {% else %} … {% endfor %}` makes its text once per item of a list, with `loop.index`, `loop.first`, `loop.last`, `loop.length` and loops inside loops, and `{% if %}`, `{% elif %}`, `{% else %}`, `{% endif %}` print a part only when a condition holds. A condition is a name, or a name compared with a value or another name, as `when:` compares, joined with `not`, `and` and `or`; a missing value counts as false, and so does a name alone that is an empty list or an empty map, which `when:` counts as true. A loop takes the filters `where`, `sort`, `unique`, `compact` and `limit`. `where: "<field>", <value>` and `sort: "<field>", "up" | "down"` also work in a placeholder; `sort` used to ignore an argument. In a prompt or instructions only a block that names a path starting with `context`, `run` or `workflow` runs, or one inside a loop of Realm's; any other stays as written. A loop makes at most 1,000 items, the loops of one text 10,000 items and 400,000 characters, and past a limit the text says how many items it left out. Where an answer needs a value the reader may not see (a secret, or in Slack a step's result), the text says `[not shown: this depends on a hidden value]` instead. `validate`, `register` and `watch` judge the paths in loops and conditions as they judge placeholders, an item's field included, and refuse a block that cannot run with the way to write it; `WarningCode` gains `TEMPLATE_BLOCK_INVALID` and `TEMPLATE_BLOCK_AS_WRITTEN` (a tag in a prompt that is not Realm's). See [Loops and conditions](docs/reference/workflow/input-map-and-templates.md#loops-and-conditions).
- **A step can remember something for later runs.** `remember:` on an agent step, or an auto step with a handler or a service, keeps a value under a named key for `keep_days` days (required, 1 to 3650). The step's entry records it as `remembered` (`EvidenceSnapshot.remembered`); when a key part is missing, empty, or not text or a number, the step remembers nothing, and its entry says why. When the workflow loads, its `key` and `value` paths are checked as `input_map`'s are (`REMEMBER_PATH_UNRESOLVABLE`, `REMEMBER_PATH_UNCERTAIN`), and steps that remember one memory must use the same key names. The store kit gains the law `EVIDENCE_KEEPS_REMEMBERED`. Library: `StepDefinition.remember` takes a `RememberConfig`, and `EvidenceSnapshot.remembered` is a `RememberedStamp`: a `RememberedItem`, or a `NotRemembered` whose reason is a `NotRememberedReason` (the words: `NOT_REMEMBERED_REASONS`). `WarningCode` gains `REMEMBER_PATH_UNRESOLVABLE` and `REMEMBER_PATH_UNCERTAIN`; `NotCheckedPath`'s `surface` gains `'remember'`.
- `get_run_state`'s step view and `realm run inspect` show what a step remembered, or why not (`remembered` and `remembered_absent` on an attempt and an answer). `realm agent`, `realm workflow run` and `realm run respond` print a line, with the reason, when a step with `remember` succeeds or takes an answer but keeps nothing.
- **A step can look up what earlier runs saved.** `recall:` on an auto step names a memory, a key and how many days to look back, and the step returns what earlier runs of its workflow saved there with `remember:`, newest first, for later steps and prompts to read. It stops when the key is missing (or returns an empty list, with `on_missing_key: empty`), when the lookup fails, and on a run store that keeps no memory (`ENGINE_MEMORY_UNAVAILABLE`). A memory is private to its workflow: `MemoryKeyRequest` takes `asked_by`, a store refuses a workflow that does not own the memory (`STATE_MEMORY_NOT_SHARED`, through `refuseUnsharedMemory`), and the store kit's `runStoreFidelityContract` gains the law `MEMORY_PRIVATE_TO_WORKFLOW`. `StepDefinition` gains `recall` (`RecallConfig`), and `callsHostDispatcher` answers `false` for such a step. An older Realm warns that `recall` is an unknown key and runs the step without looking anything up.
- **A mistake in a lookup is caught when the workflow loads.** A `recall` step is refused when no step in the workflow saves the memory it names, when its key names are not the ones the memory is saved under, or when it has a setting the lookup has no use for, such as `input_map`. Its key paths are checked as `remember`'s are (`RECALL_PATH_UNRESOLVABLE`, `RECALL_PATH_UNCERTAIN`). And a `recall` or `remember` key read straight from an agent step's output gets a warning, `MEMORY_KEY_FROM_AGENT`: a customer can write someone else's address in a message. `WarningCode` gains the three codes, and `NotCheckedPath`'s `surface` gains `'recall'`.
- **A lookup can use several addresses, and return only the newest entry per ticket.** `recall.key` takes a list of 2 to 5 keys: what is saved under any of them comes back as one list, newest first, and a key that is missing is left out. `newest_per: ticket_id` returns only the newest entry for each value of that saved field, before `limit` is counted. See [Look under two addresses](docs/reference/workflow/step-fields.md#look-under-two-addresses-and-only-the-newest-per-ticket).
- **A typo in what a step reads from a lookup is caught when the workflow loads.** Paths into a `recall` step's output are judged like any other step's, in every place that takes a path, loops included: a name the lookup doesn't have (`itms`) is refused, and a saved field that no step saves (`discnt` for `discount`) gets a warning, `MEMORY_FIELD_NOT_SAVED`, which names what is saved. An approval question that needs such a field, and a `newest_per` that names one, are refused. Realm knows what is saved when each saving step has a `value` map or an answer whose schema takes no other fields; otherwise the field is listed as not checked, as before. A lookup that looks back further than its memory is kept gets a note: `LoaderNote`'s `placement` gains `'recall'`. `WarningCode` gains the code. See [A misspelled saved field](docs/reference/workflow/step-fields.md#a-misspelled-saved-field).
- **Two emails from one customer, one offer.** `recall` takes `reserve: { for_days: 3 }`: the lookup also asks to be the one run that may save under the key, and its output says so in `reserved` and `state` (`reserved`, `waiting` with the `holder`, or `made`). While Maria's first offer waits for an answer, her next run is told so at once and can reply without a second one. Just before a step that saves such a memory calls its handler or service, Realm asks again; when another run has the key, nothing is called and the step fails with the new code `STATE_MEMORY_HELD`, naming that run. A "no", the end of the run, or the limit frees the key; a send that failed does not. A workflow is refused when a step that asks a person or an agent step saves the memory, when it is saved under another path than it is reserved under, when two steps reserve it, or with `on_missing_key: empty`. A test's `remembered` entry takes `waiting: true` (`RememberedEntry`, whose `value` and `days_ago` are then absent).
- **A workflow's test can start from a customer who has been here before.** A fixture takes a `remembered` list: what earlier runs saved, each entry with its `memory`, `key`, `value`, `days_ago` and, when a person was asked, `choice`. An entry that no step in the workflow could have saved fails its test and says why, and a misspelled list name (`memories`) is refused. See [Test a returning customer](docs/guides/test-a-workflow.md#test-a-returning-customer). `TestFixture` gains `remembered` (`RememberedEntry`), and `InMemoryStore` gains `seedMemory` (`EarlierRun`).
- **`realm memory list` and `realm memory purge`: see and clear what workflows save for their later runs.** `realm memory list` counts the entries of each workflow and memory, how many keys they are under and how many are past their keep time; it never shows a key's text or a saved value. `realm memory purge --expired` deletes the entries past their keep time; `realm memory purge --older-than` deletes those older than an age, in the one workflow `realm memory purge --workflow` names. Without `realm memory purge --force` it only says what it would delete. The runs that saved the entries stay, and Realm deletes no entry without this command. An import of an older export does not bring back what `realm memory purge --older-than` deleted. New in the command line's help: `realm memory`, `realm memory --help`, `realm memory help`, `realm memory help <command>`, `realm memory list --help`, `realm memory purge --help`. The handle of `openRealmHome` gains `listMemory`, `previewMemoryPurge` and `purgeMemory`. See [`realm memory`](docs/reference/cli/realm-memory.md).
- **`realm memory forget`: forget one customer.** `realm memory forget <workflow>` reads one key from standard input, one `name=value` line per part, and deletes what the workflow saved under exactly that key, in all its memories or only in the one `realm memory forget --memory` names, with the hold a run has on it. It names the runs that saved the entries and still hold the key, and never prints the key. Without `realm memory forget --force` it only says what it would delete. An import of an older export does not bring the entries back. `realm memory list` shows how many keys are held for a run. The handle of `openRealmHome` gains `previewMemoryForget` and `forgetMemory`. New in the command line's help: `realm memory forget`, `realm memory forget --help`. See [`realm memory`](docs/reference/cli/realm-memory.md#forget).
- **`realm run purge` and `realm db check` also speak of what runs saved for later runs.** `realm run purge` says how many entries the runs it deletes leave in saved memory, before and after it deletes; they always stayed, without a word. `realm db check --project` looks for a declared secret in a changed form in each saved entry too, and names the workflow, the memory and the run that saved it, never the secret, also when that run was purged. In its JSON such a finding carries `workflow_id` and `memory` (`CheckFinding`). The handle of `openRealmHome` gains `countMemoryOfRuns`. See [`realm run purge`](docs/reference/cli/realm-run-acting.md#purge) and [`realm db check`](docs/reference/cli/realm-db.md).
- **Realm warns when one workflow id is used from two folders.** When `realm workflow register`, `realm workflow watch`, `realm listen` or `realm agent --register` replaces a copy registered from another folder that still exists, it prints a warning that names both folders; the new copy is registered as before. `realm workflow run` and `realm agent --workflow` on a file say it too, when the workflow has `remember` and its id is registered from another folder: the two share the memory saved under that name. See [`register`](docs/reference/cli/realm-workflow.md#register).
- **A workflow that belongs to a named project can't be taken over from another folder.** A later version of Realm will let a project have a name, and its workflows then belong to it. This version refuses such a workflow's id to every other folder, with the new error `STATE_WORKFLOW_HELD`: `realm workflow register`, `realm workflow watch`, `realm listen`, `realm agent --workflow`, `realm workflow run` and `realm callback key`. A `realm listen` that is already up answers `503` `{"error":"workflow_held","status":"rejected"}`. You can meet it only once a project on the same machine uses such a later version. `WorkflowRegistrar` gains the optional `checkHolder`. See [`register`](docs/reference/cli/realm-workflow.md#register).
- **A saved memory names the workflow whose run saved it.** `MemoryRow` gains `saved_by`, always filled, and the SQLite store's `memory` table a column for it. Today it is always the row's `workflow_id`. A store that derives its rows with core's `memoryRowsOf` gets it with nothing to do but keep it.
- **A memory store can be asked what earlier runs saved under a key.** `MemoryStore` gains `rowsForKey(request)` (`MemoryKeyRequest`): the rows of one workflow, memory and key hash inside a window and not past their time, leaving out one run, newest first. The SQLite store answers it, `InMemoryStore` now keeps memory (`new InMemoryStore({ memory: null })` for one that does not), and the store kit's `runStoreFidelityContract` gains the law `MEMORY_READ_BY_KEY`.
- **For people who write a store: one run at a time can hold a memory's key.** `MemoryStore` gains the optional `reserve(request)` (`MemoryReserveRequest`, `MemoryReserveAnswer`), core the one rule behind it, `reservationDecision` (over `MemoryReservationFound` and `MemoryReservation`, the time given in the request as a field `now`), and the store kit's `runStoreFidelityContract` the law `MEMORY_RESERVED_BY_ONE_RUN`. The SQLite store (its table `memory_reservations`, in store format 3) and `InMemoryStore` have it.
- Core declares the memory store's port: `RunStore`'s `memory` (beta), `MemoryStore` and `MemoryRow`. A step whose key part is over 1 KB remembers nothing: `NOT_REMEMBERED_REASONS` and `NotRememberedReason` gain `key_too_large`.
- The SQLite store keeps memory: a remembered entry gets one row when it is written, in the same transaction, and keeps it when its run is purged (an import skips an entry already past its keep time, or one forgotten). `realm db migrate --to 2` drops the memory tables with the callback tables and says what each loses.
- The store kit's `runStoreFidelityContract` gains three laws for a store that keeps memory (`RunStore.memory`): `MEMORY_ROW_PER_STAMP` (one row per remembered entry, the row core derives), `MEMORY_OUTLIVES_PURGE` (a purged run's rows stay) and `MEMORY_IMPORT_SKIPS_EXPIRED` (an import given its reading writes no row for an entry whose keep time had ended by then). A store with no memory gets them as skipped cases. Its adapter takes `save`, the store's import, for the last law.
- **An agent step can fail when its model request fails, so the workflow's failure route runs.** `on_model_failure: fail` on an agent step that `realm agent` or `realm listen` drives fails the step when its model request fails for good (`STEP_RETRY_EXHAUSTED` or `MODEL_REQUEST_FAILED`, with `$settlement.<step>.failure_kind`). The step's error entry keeps the failure's message, the requests' texts, the tries and their cost. A failure that needs a fix first, or one Realm cannot place, leaves the run open as before. Without the key nothing changes. `StepDefinition` gains `on_model_failure`.
- **`on_model_failure: default`.** An agent step whose model request fails for good under `realm agent` or `realm listen` completes with its default answer, `validation_exhaustion.default_output`, which must fit the step's `output_schema`. The record keeps the failed request as an error entry, then the default answer marked `settled_by_default`, and `$settlement.<step>.failure_kind` says why. `realm agent` now prints a line whenever a step takes its default answer, including after refused answers (`validation_exhaustion.mode: default`), which it did not show before.
- **A later step can read why a step failed.** `$settlement.<step>.message` holds the failure's own message (a provider's, a handler's, an adapter's or Realm's own), for a step that failed or took its default answer after its model request failed. An approval question, and so the Slack post, can show it, with every secret Realm knows of hidden (your home folder and user name aside when a `realm` command other than `realm mcp` and `realm serve` opens the question); a prompt or an `input_map` can take it. `realm workflow validate` prints a note when it reaches a prompt or an `input_map`, listed under `notes` in `--json`; `loadWorkflowFromFileWithDiagnostics` and `loadWorkflowFromStringWithDiagnostics` return those notes beside `notChecked`. Each note is a `LoaderNote`. Under `--failure-text hidden`, an assistant sees such a copy in a prompt, a gated step's instructions or a condition's value as its length only. Under `--failure-text hidden`, an approval question that read the message reaches an assistant with it as its length (`PendingGate` gains `resolved_message_shaped`; stores declare `LoadBearingRunRecordField` `'pending_gate'`).
- **`get_run_state`'s reply has a published schema.** `docs/reference/mcp/run-state.schema.json` describes every field and word of the reply, built from the same lists the engine uses, so the file and the code cannot drift (a test regenerates it). Every list in it is open and every object accepts a key it does not know: a new word or field is never a breaking change. `run-state.added-after.json` says the release each field and word arrived after, and the page says what a program does with a word it does not know.
- **`get_run_state` declares its reply's shape on the MCP wire.** `tools/list` carries the published schema's two shapes (`docs/reference/mcp/run-state.schema.json`, draft 2020-12) under one object root as the tool's `outputSchema`, and every ordinary reply carries the same object as `structuredContent` beside the JSON text it always sent, so a host that validates replies can. A refusal (a run not found) stays an ordinary result and fits the schema's second shape. If a reply ever does not fit the schema, it arrives as an error result whose text starts with one plain sentence and holds the complete reply as JSON.
- **`workflow.yaml` has a published schema.** `docs/reference/workflow/workflow.schema.json` describes every field, every word list, which keys a step of each kind may carry and which keys need another, built from the loader's own lists, so the file and the loader cannot drift (a test regenerates it; every real workflow file in the repository is checked by both); an editor names the wrong key or word at its own place. `npm run docs:schema` writes it.
- **The schema of `workflow.yaml` reaches you where you are.** `realm workflow schema` prints the installed version's schema — byte for byte the published file (`realm workflow schema --help` describes it); `realm workflow init` opens the new `workflow.yaml` with a `# yaml-language-server: $schema=…` line that names that version's schema, so an editor that reads such lines checks the file as you write it; and the MCP tool `get_workflow_schema` returns it to an assistant that has only MCP — whole, or one part by name (`part: steps:agent`, …) to stay under the reply limit (a reading tool: a `--read-only` key may call it).
- **Every word list of `get_run_state`'s reply has a runtime list.** For a program that wants the words without reading the types: `ADMITTED_BY_WORDS`, `BLOCKING_DEP_STATES`, `CACHE_AUTO_PRICES_FROM_WORDS`, `CACHE_AUTO_PRICE_EXCLUSIONS`, `CACHE_CONTROLS_PROVEN_WORDS`, `DECLARED_CAUSES`, `DECLARED_STATES`, `ENACTOR_KINDS`, `ENVIRONMENT_STATES`, `GATE_ON_EXPIRY_WORDS`, `LOAD_ERROR_CODES`, `MODEL_ATTEMPT_THEN_WORDS`, `PRICE_SOURCE_CLASSES`, `REQUIREMENT_KINDS`, `RUN_STATUSES` and `TRIGGER_RULES`. Nothing else changes.
- **A claim with no time limit now says why.** When Realm takes a claim on a step it cannot time-box — an agent step, or an `auto` step of a workflow with finalizers — it writes the reason on the claim (`ClaimRecord` gains `deadline_absent`: `step_not_auto` or `finalizer_bearing`); `get_run_state`'s health evidence, `realm run inspect` and the exported record carry it, and a claim written before this release reads as `not_recorded`. Library: `claimDeadlineOf` returns the deadline with its cause (`ClaimDeadlineAbsent`, `CLAIM_DEADLINE_ABSENT_CAUSES`) and, as `computeClaimDeadline` does, takes the time as a parameter `now`; `computeClaimDeadline` is unchanged. Stores: the new fidelity law `CLAIM_KEEPS_DEADLINE_CAUSE`.
- **A run whose next work is the engine's, and that nobody is driving, shows on `realm run list --stuck` after a minute.** The new finding `owed_undriven` names the step and the command that moves it (`realm run advance <run-id>`); `realm run inspect` and `get_run_state`'s `run_health` carry it too. `--older-than` now sets this finding's limit as well as the idle finding's. `RunHealthFinding`'s `kind` gains the word: a program that switches exhaustively on it must add the case. `ClassifyRunHealthOptions` gains the owed threshold.
- **An operator can keep a failure's words from an assistant in `get_run_state` and in the replies to its own calls.** `realm mcp --failure-text` and `realm serve --failure-text` take `shown` or `hidden` (`--failure-text <shown|hidden>`); `REALM_MCP_FAILURE_TEXT` sets it for them, for the `realm-mcp` command and for a program's `createRealmMcpServer`, and a program can pass it in `RealmMcpServerOptions` (`RealmMcpServerOptions.failureText`); `hidden` wins, and the default is `shown`. Under `hidden`, the words a provider, a handler or an adapter put in a failure show as their length (`‹string, N characters›`) in `failures[].message`, `drive_failures.entries[].message`, the `drive_failing` reason, a handler's abort message, `terminal_reason` and the warning that the project's code could not be loaded, with the step and its code, category or class kept, and Realm's sentence around the failure in `terminal_reason`, the `drive_failing` reason and that warning; the run's record and `realm run inspect` keep the words, and the reply's `disclosure` says `failure_text: "withheld"`. The replies of the assistant's own calls do the same: a failed step's `errors[0]` and its `error_details` (keys kept, a retried step's `stepName`, `attempts` and `exhausted_by` kept, and a number in `status` or `retry_after` kept), a handler's abort in `context_hint`, and `start_run_batch`'s `started[].terminal_reason`; a refusal of the call itself stays. The error a workflow's code throws while it is loaded is shaped the same way, in every reply's `errors[0]` and in `get_run_state`'s `not_priced[].detail`. The server advertises the value as the `realm/failure_text` capability, a start line says when it is `hidden`, and `--check` prints it. See [Run state and health](docs/reference/mcp/run-state-and-health.md#failure-text).
- **A `realm agent` that dies in its own startup checks leaves a mark on the run.** A refusal for want of a key, a model, a usable `--base-url` or a loadable provider module, with `--run-id`, is recorded as a drive failure of kind `startup_failure` before the command exits, so `realm run list --stuck`, `realm run inspect` and `get_run_state` show it; the refusal's closing sentence says what was recorded. `realm listen` writes the same mark for a child killed by a signal before it wrote anything to the run, never for an exit code. `DriveFailureRecord`'s `error_class` gains the word: a program that switches exhaustively on it must add the case. The cases Realm cannot record are named on the `realm agent` page.
- **A run's ending says who ended it.** `realm run abandon`, the assistant's `abandon_run` tool and `realm run cleanup` now record the program that ended the run: its name, how the name is known (from REALM_OPERATOR, from the OS user, or named by the program that runs Realm) and the command or tool. Every ending sentence and `realm run inspect` say it, for example "It was abandoned with 'realm run abandon', by dana@host (from the OS user), with the reason "duplicate order"." `get_run_state` gains `sealed_by_actor` and `sealed_by_door`. Realm names a program, never a person. On the assistant's side and in piped output the name is masked as environment values are: the part of it that matches an environment value of 8 characters or more, such as a long OS user name, shows as `[REDACTED]`; REALM_OPERATOR's own value is not counted. `realm run abandon` and `realm run cleanup` now read REALM_OPERATOR; a value they cannot use gives a warning, not a stop. `SealedBy`, `SealRunDelta` and `abandonRun` gain optional members, and the store kit gains `SEAL_RUN_KEEPS_ACTOR`. Core exports `SEAL_DOORS` and `SealDoor`, the words for the command or tool. Old runs read as before. (#625)
- **`get_run_state` lists a run's failures, and `realm run inspect` prints them.** `failures[]` joins the reply — one entry per failed step: the error code, its category, why Realm stopped retrying, the action word on the entry, the attempt and the error's message (one over 500 characters is shown as `‹<N> characters, not kept›`); an entry written by Realm 0.50.0 or earlier reads `absent: "written_before_failure_words"` with its message — and `failures_more` counts what the reply ceiling left out. `inspect` prints one line per failed step under `Failed:`. `failed_steps` and `terminal_reason` are unchanged.
- **A failed step's evidence entry says which error, from which layer, the error's action word, and why Realm stopped retrying.** `EvidenceSnapshot` gains `error_code`, `error_category`, `agent_action` and `stop_reason` (`no_retry_policy`, `total_timeout`, `non_retryable` or `attempts`), written on every failed attempt's entry from this version (the stop reason on the last); `attempt` is now written on every attempt's entry (`1` without a `retry` block); `exhausted_by` is unchanged. A guard whose condition cannot be evaluated records `GUARD_RESOLUTION_ERROR`. A library reply's `evidence` entries are the record's and carry the new fields.
- **`realm rollback` undoes the last migrate of this home, using the record it left** (#616): it reads `~/.realm-backups/migrations.jsonl`, the record `realm db migrate` keeps, and, when the store file is at the version that migrate reached, steps it back to the version before it as `realm db migrate --to` does: a backup first, every run kept, the step back recorded, and the command that installs the older Realm printed last. A home migrated by Realm 0.50.0 or later has that record. It refuses, and changes nothing, when the home has no record, the file is at another version, or the last record is a step back. `realm rollback` takes no options (`realm rollback --help` describes it). See [`realm rollback`](docs/reference/cli/realm-db.md#realm-rollback).
- **`realm run reclaim --claimed-at`** `<stamp>`: with `--step`, the time the step's claim was taken. The step is freed only while that is still its claim, and a reclaim refused for want of it prints the command to run.
- **A run store can keep a callback store beside each run, for store implementers (`@beta`)**: `RunStore` gains the optional `callbacks` member, a `CallbackStore` with `read`, `countPending` and the per-run purge pair, and `CreateRunOptions` gains `callback`, a `CallbackRegistration` (the address, its host label and a webhook id). A store that keeps a callback store writes the run's `CallbackRow` in the same step as the run; `read` returns a `CallbackView`, which never carries the address; `CallbackLastStatus` names the last answer a try got. `InMemoryStore` keeps one unless it is built with `new InMemoryStore({ callbacks: null })`, and then refuses a `callback`. `realm listen` writes a run's row and reads it, `realm run inspect` and `realm run purge` read it, and purge removes it. The store of `@sensigo/realm-store-sqlite` keeps one, in its file's `callbacks` table, and writes a run's row in the same transaction as the run; the JSON store keeps none and ignores a `callback` it is given. `@sensigo/realm-testing` exports `callbackStoreContract` and `CALLBACK_STORE_LAWS`, the laws such a store keeps.
- **A callback store has a sender side, for store implementers (`@beta`)**: `CallbackStore` gains `due`, `claim`, `freezeBody` and `mark`. `due` lists the rows to send now, one per host per round (`CallbackItem`); `claim` takes one by a conditional write (`CallbackClaimRequest`, `CallbackClaimResult`, `CallbackClaimedItem`); `freezeBody` sets once the body every try sends (`CallbackFreezeResult`); `mark` records a try's outcome (`CallbackMarkRequest`, `CallbackMarkResult`), and `delivered` and `failed` clear the address and body in the same write. `CallbackRow`'s `status` is a `CallbackStatus`, and `CALLBACK_STATUSES` and `CALLBACK_LAST_STATUS_WORDS` list the words `CallbackStatus` and `CallbackLastStatus` take. `callbackStoreContract` gains the sender's laws. `realm listen` uses them to send callbacks. `CallbackStore` also gains `countWaiting`, how many rows wait to be sent (their run finished), and `expireOverdue`, which expires the rows still due 3 days after their run finished, answering a `CallbackExpiredItem` for each.
- **A callback store can keep signing keys beside the callback rows, for store implementers (`@beta`)**: `CallbackStore` gains `keys`, a `CallbackKeyStore` holding, for each workflow and host, a current key and, for a while after a rotation, a previous one (a `CallbackKeyPair` of `CallbackKeySlot`s, each in the slot a `CallbackKeySlotName` from `CALLBACK_KEY_SLOTS` names). `make` writes a key only when the pair has none, so two makers end with one (`CallbackKeyMakeResult`); `rotate` keeps the old key as the previous for up to 7 days, and the previous stops being returned or counted the moment its time passes (`CallbackKeyRotateRequest`, `CallbackKeyRotateResult`); `replace` writes a key only where the current one cannot be read (`CallbackKeyReplaceResult`); `endPrevious` and `delete` remove keys (`CallbackKeyEndResult`, `CallbackKeyDeleteResult`). A key is 64 lowercase hex characters and is never part of a callback row, a run or a view. `@sensigo/realm-testing`'s `callbackStoreContract` holds a store to these laws. `list` answers every pair that holds a live key, without any key's text (`CallbackKeyListing`, each slot a `CallbackKeySlotInfo`).
- **A held step's state reads its claim's lease.** `Cond` gains `lease_held`: a claim whose lease its program holds, which `force` discharges. A claim whose lease no program holds is reported like a claim past its deadline; on the CLI, an agent step's lines also name `realm agent` (see "`realm agent` takes back, once, a step whose claim's lease no program holds"). `realm run cleanup` keeps, and `realm run resume` and `realm run purge` refuse even with `--force`, a run whose leased claim's lease cannot be checked. `realm agent` takes a leased claim for every agent step it drives (see "`realm agent` holds its step under a lease while its model works"). (#729)
- **The text of each model call is kept on the run's record**. Under `realm agent` and `realm listen`, each model request a step makes that gets an answer keeps the text Realm sent, its tool list and the reply, on the step's evidence entry (`model_text`). A drive that fails keeps, on its drive-failure entry, the requests its failure covers, including a last request that got no answer. Known secret values are replaced by `[REDACTED]`. Each text is cut at 64 KB, and a failure keeps at most 64 KB in all, each cut marked with the text's full size. `realm run inspect --verbose` prints the texts under each step and failure, says why there are none, and checks each request's system text, tool list and prompt against the hashes Realm kept when it sent it (for a prompt built from a template, its text up to the first value the run fills in). On by default; `realm agent --no-record-model-text` or `realm listen --no-record-model-text` turns it off. `get_run_state` never shows the texts, and a listing of runs leaves them out.
- **`@sensigo/realm-testing` adds `takeBackContract` and `TAKE_BACK_LAWS`**: the laws a store keeps so that the engine takes back a step whose lease no program holds exactly once, never one whose lease is held, absent or cannot be checked, and never twice before a person reclaims it. The take-back itself is internal to the engine, and `realm agent`'s watch uses it. (#729)
- **`realm callback key` makes, prints and changes the key a receiver checks a callback's signature with.** `realm callback key [workflow] --host <host>` prints the key Realm keeps for that workflow and receiver host, making one first when there is none; `--whsec` prints it in the `whsec_` form; `--rotate` makes a new key and keeps the old one for `--keep-previous <hours>` (1 to 168, default 24); `--end-previous` ends the old one at once; `--replace` makes a new key when the stored one cannot be read; `--delete` removes the keys. Keys are stored sealed under a master key kept outside the database: `REALM_ENCRYPTION_KEY`, the file `REALM_ENCRYPTION_KEY_FILE` names, the command `REALM_ENCRYPTION_KEY_COMMAND` names, or a file `encryption.key` this command makes in the Realm folder. New: `realm callback`, `realm callback --help`, `realm callback help`, `realm callback help <command>`, `realm callback key`, its argument `realm callback key <workflow>`, and its options `realm callback key --delete`, `realm callback key --end-previous`, `realm callback key --help`, `realm callback key --host`, `realm callback key --keep-previous`, `realm callback key --replace`, `realm callback key --rotate` and `realm callback key --whsec`. See [`realm callback`](docs/reference/cli/realm-callback.md).
- **`REALM_ENCRYPTION_KEY_COMMAND` names a command that prints the master key the callback keys are sealed under.** Realm runs it directly (no shell: the words are split on spaces, and a double quote keeps a word together), waits at most 30 seconds, and reads the key from what it prints: 64 hexadecimal characters. It is read after `REALM_ENCRYPTION_KEY` and the file `REALM_ENCRYPTION_KEY_FILE` names, and before the file `encryption.key` in the Realm folder. A command that fails, takes too long or prints something else is an error: Realm never falls back to another source, and never makes a master key file, then. Its output and its error text are never shown. The setting is hidden in logs, and `realm listen` does not pass it on to the agents it starts (a `.env` file in the workflow's folder still reaches them).
- **`realm db check` counts the callback keys Realm holds.** When the store holds any, it says how many, and, when this shell has a master key, how many were sealed under another one; it prints no key. It compares the master key's fingerprint recorded with each key, so it cannot tell a damaged key from a good one.
- **`realm listen` takes the callback addresses you allow.** `realm listen --callback-allow` and `realm listen --callback-allow-private` name the receivers a request may give as its callback address in its `realm-callback-url` header: the first for receivers on public addresses, the second for one that may also be on a private, local or shared address. Each entry is a host name, with a port if it is not 443 (`http://` before it for plain http); a bad entry, or an address that could never be used, stops `realm listen` at start with the reason. Without either flag every callback address is refused. At start it says which hosts are allowed, which master key is in use, and for each workflow and host whether its signing key can be read. When the run ends, `realm listen` sends its result there, signed: see [Receive a callback](docs/guides/webhooks.md#receive-a-callback). See [`realm listen`](docs/reference/cli/realm-listen.md).
- **`realm listen` refuses a callback address with `503` while 1,000 callbacks are waiting.** A request whose `realm-callback-url` header names an address that Realm would otherwise accept gets `{"error":"callback_backlog"}` and no run is made. New: `realm listen 503`.
- **`realm listen`'s read address says how a run's callback stands.** For a run that has completed, failed, aborted or been abandoned and was given a callback address, the reply gains `callback` with `state` (`pending`, `delivered` or `failed`), `attempts` and, when they apply, `last_status` (after a try) and `next_try` (while pending). Changed: `realm listen read 200`.
- **`realm listen` sends a run's result to the callback address a request named.** The `POST` carries `webhook-id`, `webhook-timestamp` and `webhook-signature` (Standard Webhooks, `v1`), the body `{"type":"run.finished",…}`; a receiver that answers with anything but `2xx` or `410` is tried again for up to 3 days (1 hour after the first try when its last answer was a `4xx` other than `408`, `425` or `429`). See [Receive a callback](docs/guides/webhooks.md#receive-a-callback). `realm run inspect` shows how a run's callback stands on a `Callback:` line.
- `EvidenceSnapshot.model_attempts` and `DriveFailureRecord.model_attempts`, the failed tries of a step's model requests (no text), and `StepMeta.modelAttempts`, the member that carries them (`realm agent` and `realm listen` fill them in for an agent step that declares `retry`; see Changed); core's `MODEL_FAILURE_KINDS`, `ModelFailureKind`, `ModelAttempt` and `classifyModelFailure` (its input, `ModelFailureFacts`), which says from a failure's own values whether another try can fix it.
- **A program that drives a run can settle an agent step failed because its model request failed, and a later step can route on why.** `executeChain` takes a new member, `ExecuteChainOptions.modelFailure`: whether a later try might pass (`transient`) or the request will fail the same way (`permanent`), why the step stopped trying, the failure's message, the attempt, its class (a `ClaimableErrorClass`) and its status. Core settles the step failed with one error entry, or, for a step with `on_model_failure: default`, completes it with its default answer after that entry, and mints the code: `STEP_RETRY_EXHAUSTED` when the step's `retry` used up its tries or its time, otherwise the new `MODEL_REQUEST_FAILED` (`ErrorCode` gains it). The entry's `StepDiagnostics` gains `failure_kind`, which a later step reads as `$settlement.<step>.failure_kind`; it is absent on every other step, so a template reads it with `| default`. The store kit gains `EVIDENCE_KEEPS_FAILURE_KIND`. `realm agent` and `realm listen` pass it for a step that declares `on_model_failure: fail` or `default`, and `executeChain` refuses it for a step that declares neither, or `default` without `validation_exhaustion.default_output`, or with a `stop_reason` the step's `retry` contradicts (`attempts` or `total_timeout` without one, `no_retry_policy` with one).
- **`realm serve` takes named keys: one key per caller, which you can cut off on its own.** `realm serve key add <name>` makes a key and prints it once; `--expires <days | YYYY-MM-DD | never>` gives it an end (no end by default). `realm serve key list` shows each key's name, when it was made and when it ends; `realm serve key remove <name>` cuts one off, refused from the next request, with no restart. The keys live in `serve-keys.json` in Realm's home, which holds each key's name and the SHA-256 of its text, never the text. A request with a key is recorded under the key's name, "from the server's key": on the steps it runs, the claims it takes, an `abandon_run` and an answer, whose principal is the key's (`{ kind: 'api_key', id: <name> }`). `REALM_SERVE_TOKEN` works as before, beside the keys or alone (#625).
- `RealmMcpServerOptions` gains `limits` (beta): a program embedding Realm can limit a server to some tools (`readOnly`, `tools`) and some workflows (`workflows`); a call outside them is refused with `CALL_OUTSIDE_LIMITS`, naming the caller and the limit. `@sensigo/realm-mcp` exports the reading tools' list (beta), `READING_TOOLS`.
- **`realm serve key add` takes `--read-only`, `--allow <tools>` and `--workflows <ids>`:** the server refuses a call outside a key's limits and names the key and the limit. A key file with a limited key is format 2; one whose keys have no limits stays format 1. See [A key's limits](docs/reference/cli/realm-mcp-and-serve.md#a-keys-limits) (#625).
- **`realm serve key add` takes `--watch`: a key for a dashboard or a teammate that only watches runs.** It may call only the reading tools, and each reply shows the run's shape (ids, status, times, each step's attempts, times and costs, each failure's kind and code), never its data. Beside it, `--allow` takes reading tools only and `--workflows` narrows it to those workflows' runs; `realm serve key list` shows it as `watch-only (run values hidden)`. See [A key's limits](docs/reference/cli/realm-mcp-and-serve.md#a-keys-limits).
- **A failed step's kind shows where operators and assistants read a failure.** `get_run_state`'s `failures[]` gains `failure_kind` (`transient` or `permanent`) on a step that took its failure path after a failed model request, also under `--failure-text hidden`; `realm run inspect`'s line under `Failed:` gains a `kind:` clause between `stopped:` and `next:`. A failure without it shows as before.
- A run's recorded project code now includes the project's lockfile: `ExtensionIdentityEntry` gains `lockfile`, an `ExtensionIdentityLockfile` (the files and a SHA-256 over them, none found, or unreadable). `realm run inspect` and `--check-drift` show it, and a changed lockfile counts as changed code for the drift warning, `realm run advance` and carrying a run on. A process reads each lockfile once, before it first loads the code of a project that uses it, and keeps it (#828).
- `QuoteCheck` gains `cause` and `join_at`: a quote that check_quotes refuses for joining text across a blank line is `not_found` with `cause: 'blank_line_join'` and the quote's offsets of each refused join, and its warning says to quote each part separately (#845).
- Every registry entry records where its code came from (#828): the new types `CodeSource` and `ProjectSource`; `ExtensionRegistry`: `register` takes an optional source, `entry(kind, name)` returns it, and `copyEntry(from, kind, name)` copies an entry with its source; `@sensigo/realm-mcp` exports `projectSourceOf` (`projectSourceOf(module)`).
- Each attempt's evidence entry of a step that runs a handler or an adapter records which code Realm chose for it, as `code_source` on `EvidenceSnapshot` (beta), typed `StepCodeSource`: Realm's built-in with Realm's version, a catalog adapter, the project's own module with its fingerprints or why they could not be read, or code a host registered, and whether it replaced a built-in; or why no code was chosen. `realm run export`, `get_run_state` and a library reply's `evidence` entries carry it (#828).
- `codeSourceOf` (beta), as `codeSourceOf(entry, definition)`, reads an evidence entry's `code_source`, or why it has none, as `CODE_SOURCE_ABSENT_CAUSES` (beta; its type `CodeSourceAbsentCause`) lists: `unreadable`, `not_a_code_entry`, `definition_unavailable`, `not_a_code_step`, `predates_code_source` (#828).
- `realm run inspect` shows which code ran each attempt: a line when the code is not Realm's own or replaced a built-in, when nothing was registered, and "not recorded" on an entry written before Realm recorded it, while its workflow is registered at the run's version; a failed step's line under `Failed:` names it too (#828).
- `get_run_state`'s attempts and failures carry `code_source` (beta): which code Realm chose for the attempt, or why the record does not say (#828).
- Every reply of `execute_step`, `start_run`, `advance_run`, `submit_human_response` and `present_question`, and the library's reply to the same calls (`EngineReply`), now says when a step's code replaced one of Realm's built-ins during the call: one `warnings` line per step and the new `replaced_built_ins` list. `drainFinalizers` returns the same list for the finalizers it ran, and `realm run advance`, `realm run drain` and the question-expiry timer print the line. (#828)
- **The commands and the webhook result say when a project's code replaced a built-in.** `realm agent`, `realm workflow run` and `realm run respond` print `⚠ Step '<step>' was served by <code>.`; `realm run diff` says under its table where the two runs' code or lockfile differs, or why a step's code was not compared; and `realm listen`'s read address, a wait and a callback add `built_in_replaced: true` to a completed run, cleanup steps not counted. `realm agent`, `realm workflow run` and the Slack notifier also wait for the cleanup steps that follow a question's time running out, which a command could end during. (#828)
- `get_run_state`'s step view shows when each attempt started and finished: `started_at` (for an agent step, when its first model request left) and `completed_at`, or `started_at_absent` when Realm has no record of the start.
- Each failed try in `model_attempts` records when it was sent (`sent_at`), and a request re-sent after a refusal keeps its first send's time in `request_start`, so `get_run_state`'s step view shows a retried step's true start. `ModelAttempt` gains `sent_at`.
- `createRealmMcpServer`'s `limits` takes `watch: true` (beta): a caller that only watches runs. It may call only the reading tools, and every reply of theirs shows each run's shape (ids, status, times, each step's attempts, times and costs, each failure's kind and code) and none of its data: values as their type and size, a list or an object as one shape, the question withheld, no prompt fingerprints. The receipt says `values_cause: watch_key`.

### Changed

- **A long approval question is shown whole.** A gate's question and the step's output beside it now have room for 10,000 characters instead of 600, counted as Slack writes them (`&` counts as five), in Slack, the terminal and the assistant's form. Past that they are cut as before, with the sentence that says how much is shown. In Slack a long one takes several blocks, shown open, breaking at the end of a line where it can. In Slack the step's output still shows only as types and lengths, so put what a person must read in `gate.message`. A question cut before the upgrade keeps what it showed; `VIEW_BUDGET` is now 10,000.

- **`realm agent` and `realm listen` go on after a failed step.** The drive runs whatever became ready — a `one_failed` or `all_done` step, other branches — in the same drive, where before a second `realm agent --run-id` had to run it, and a run `realm listen` drove never got one. Its exit code is still 1 whenever a step failed during the drive, even when the run then completed; when the run completed, a line at the end says so. A step left open (a setup failure, a give-back, answers refused before `validation_exhaustion`'s limit is reached) still stops the drive as before.
- **On MCP, a reply says each held step's state.** A step whose deadline is ahead is waited on, and freeing it comes with the warning that it may run twice. One whose deadline passed is reported to the user, with a person able to free it. One whose claim has no deadline or cannot be read is waited on, with a person able to free it if its program has stopped, unless the claim names a lease, which decides instead (see "A held step's state reads its claim's lease"). `execute_step` on a held step says the same, the library's `executeStep` refusal of a held step says its state in `context_hint`, and the protocol's `report_to_user` and `await` texts name the case.
- **Each held step carries a `reclaim` way for a person, with its conditions.** In the library, `WAY_VERBS` gains `reclaim`, and `WayOn` the new `ReclaimWay`; `Cond` gains the conditions `claim_deadline_ahead`, `override_claim_unknown_age` and `rerun_not_idempotent`; `UNAVAILABLE_CODES` and `FactsByCode` gain the codes `not_held`, `store_keeps_no_claims`, `fence_required` and `claim_changed`, and `held_elsewhere`'s facts gain the claim's stamp (`claimed_at`) and, for a deadline that cannot be read, `{ absent: 'unparseable_stamp' }`. `WayRenderer` and `LIBRARY_WORDS` gain `reclaim` with the list: a program that writes the full `WayRenderer` itself adds a `reclaim` function, and one built with `withLibraryWords` renders it in Realm's words.
- **A reply that ran a chain after your step says your step was recorded.** `execute_step`, `start_run` and `executeChain` keep `status`, `errors`, `error_code`, `agent_action` and `stopped_step` as before, and add `own_act` (`EngineReply`, beta): the called step, or the run's creation, was recorded, and the reply's text opens with it. `realm agent` prints the agent step's own ✓ and the chained steps' `→ [auto]` lines, and `realm workflow run` the agent step's own ✓, after its chain. `executeChain` takes `advanceRun`'s step callbacks (`ExecuteChainOptions`). (#625)
- **`reclaimStep` takes optional `definition`, `force` and `claimed_at` (beta), and judges a reclaim as the reply offered it.** With `force: true` it frees a step only as its `reclaim` way was offered: a stamped claim whose deadline is ahead or unknown needs its `claimed_at`, unless no program held its lease when it was checked, a stamp that is not the claim's is refused and nothing is removed, and the reclaim record names the `conditions_discharged`. Every refusal but a step not held is thrown as a `WorkflowError` carrying `refusal` (beta, also on `WorkflowErrorOptions`); `ReclaimResult` gains `conditionsDischarged` and `refusal` (beta), and `ReclaimStepOptions` the three members. A call without them behaves as before.
- **`execute_step`, `advance_run`, `start_run` and `submit_human_response`, on a run that had already ended, say how it ended, from the record only.** One sentence per ending: which steps failed, which step or guard aborted it, a question's time-limit default or abort, 'realm run cleanup', the reason an abandon was given, or a record whose ending was worked out without a seal. An abandoned run no longer says an operator ended it; it names the program that ended it, when that program's name is known (see "A run's ending says who ended it"). (#625)
- **The CLI says each held step's state and how to free it.** `realm run advance`, `realm run drain`, `realm run respond`, `realm agent`, `realm workflow run` and `realm run inspect` say whether a held step's deadline is ahead or passed, or that its claim has none. They say to wait where it can still finish, then each condition, then the `realm run reclaim` command with the claim's stamp. The reclaim dry run lists every held step's command, and `realm run reclaim --all` frees only the claims it read. No held-step line says a program died.
- **The CLI says how a run ended, from the record only.** `realm agent --run-id` refuses an ended run with the sentence for how it ended, naming the steps that failed, and never says an operator ended it. The `Ended:` line of `realm workflow run` and `realm agent` says it for every ending the command had not already printed, once (before, only an abandon), so `realm workflow run` no longer shows "aborted" without why. `realm run advance`'s `Stopped:` line says it for a run that had already ended or that another program ended during the call, whatever the ending (before, only an abandon), and `realm run respond` says it when the question's run has ended. `realm run inspect` no longer calls an abandon an operator's ending. (#625)
- The error-codes and run-state reference pages' counts and the list of codes nothing raises are written by `npm run docs:tables` and checked by a test; the status vocabularies (error codes, categories, actions, stop reasons, `next_actions_status` words, phases, evidence statuses, skip kinds, claim states, drive-failure classes) are runtime lists in core. No reply or record changes.

- `RunStore` gains an optional `scanListed`, a listing of runs that leaves each model call's text out; a store without it keeps working, and Realm lists through `scan` instead.
- In the library, a listing's run has its own types, `ListedSnapshot`, `ListedRecord`, `ListedScanPage` and `ListedScanItem`, and `update` does not accept a `ListedRecord`; `RunStore`'s `scanListed` returns them, and `classifyRunHealth`, `findEligibleSteps` and `getWorkflowForRun` take a listed run as well as a full one.
- In the library, `EvidenceSnapshot` gains `model_text`, a `ModelText`: the texts of each model call of the attempt, or a marker saying why there are none. `StepMeta` gains `modelText`, which the engine writes on the attempt's entry as `model_text`.
- In the library, `DriveFailureRecord` gains an optional `model_text`, a `DriveFailureModelText`. Stores list runs without it at every ring position, and refuse with `STATE_EVIDENCE_REWRITTEN` a write that would change or remove it.
- For a `--provider-module` provider, `@sensigo/realm-cli/agent` exports `ModelTextReport`: a provider returns `modelText`, one report per entry of `usage`, to have its calls' text kept, masked and cut as Realm's own; one that returns none gets `provider_did_not_report`.
- **A held step whose claim's lease could not be checked says why.** Where Realm cannot tell whether a step's program still holds its claim's lease, the words that say whether to wait for the step and how to free it now say what the check found (no lease file, a file that is not a lease, a file it cannot open or read, or no check made on that read), instead of saying the claim has no deadline. That covers the MCP replies and `execute_step`'s refusal (and the library's `context_hint`), `realm run advance`, `realm run drain`, `realm run respond`, `realm agent`, `realm workflow run`, `realm run inspect`, and `realm run reclaim` (the lines under each step, and `--step … --force`). `realm agent` makes such a claim for every agent step it drives, as does a program calling `claimStepForDrive` (`@beta`). (#729)
- **The lines that name who holds a step say what its claim's lease showed.** For a step another program took under a lease, `realm run advance`'s `In flight:` line and `realm run reclaim`'s dry-run header say when it was taken (the first also by whom, and what the lease check found when work is owed or a question is open) instead of "in flight" or its deadline. The waiting, taken and not-recorded lines of `realm agent`, the taken and not-recorded lines of `realm run advance`, the waiting line of `realm workflow run` (its closed prompt and its taken, not-run and not-recorded lines name the holder, and its waiting line says the lease), `realm run inspect` on a run that has ended or whose workflow cannot be read, `realm run reclaim --all`, and the refusals of `realm run resume` and `realm run purge` say what the lease check found, instead of a deadline or "a live runner". `realm agent` makes such a claim for every agent step it drives, as does a program calling `claimStepForDrive` (`@beta`). (#729)
- **`realm agent` takes back, once, a step whose claim's lease no program holds.** When the agent step `realm agent` waits on was taken under a lease that no program holds any more (for example, because its drive was killed), `realm agent` takes it back and runs it, saying so first, instead of waiting 60 s and stopping. It does this once per step until a person reclaims it. After that, it stops and prints the reclaim command with its conditions. A drive with no program name takes nothing back and says how to name it. `realm agent` now claims under a lease itself (see "`realm agent` holds its step under a lease while its model works"). (#729)
- **`realm agent` holds its step under a lease while its model works.** A drive now claims an agent step before it calls the model, under a kernel lease in the home's `claim-leases/` folder, and holds it until it saves the result. A second `realm agent`, or a `realm workflow run` prompt, waits instead of running the step beside it; before, both could call the model. A drive that stops without finishing the step gives the claim back first and says so. That covers a failed step, a result the engine refused, and Ctrl-C, SIGTERM or SIGHUP. On a signal, it then ends by that signal (a second one ends it at once), so a script loop over runs stops, also when its output goes through a pipe. A killed drive leaves a lease no program holds, which `realm agent` takes back once (see "`realm agent` takes back, once, a step whose claim's lease no program holds"). A drive whose `claim-leases/` folder cannot be written stops before the model call, saying why. `@sensigo/realm-store-sqlite` exports the folder's location (`claimLeasesFolder`). (#729)
- **The screens that show a killed drive's step name `realm agent`.** For an agent step whose claim's lease no program held, and which `realm agent` has not taken back since a person last reclaimed it, `realm run inspect`, `realm run advance`, `respond`, `drain`, the reclaim dry run and `realm workflow run` now add `Or let realm agent --run-id <run> --provider <provider> --model <model> take it back and run it (this step's one automatic take-back until a person reclaims it).` The reclaim command stays. (#729)
- **An answer through `submit_human_response` carries the run on.** When the answer comes from the conversation that opened the question (it passes back the claim_token), and the server's code is the code the run last ran with (a server that records no code identity carries on a run that recorded none either), the steps after the answer run in the same call. They run up to the next pause, and no step starts later than 240 seconds after the call's start. The reply keeps the answer's facts: `gate_claim` gains `carried_on`, `not_carried_on_because`, `chain_stopped`, `continued_by` and `answered_by` (the name the answer was recorded with). A form's answer carries on when the form came from the call that opened the question, within the form wait's time; any other form does not. (#625)
- In the library, `submitHumanResponse` carries the run on in the same way for a program that passes back the opening reply's `claimToken` with a registry. `SubmitGateOptions` gains `traceBufferStore`, for the steps it runs, and `budget`, whose `remainingMs` is read before each next step starts (without it nothing bounds the carry-on). `EngineReply`'s `gate_claim` gains the members above, and `AdvanceCaller` (with its list in `ENTRY_CALLERS`) gains `submit_human_response` and `submitHumanResponse`, the words such a call runs the steps under. (#625)
- `realm agent` and `realm listen` now write `model_attempts` for an agent step that declares `retry`: on its evidence entry when it succeeds after a failed try, and on its drive-failure entry when the run is left open. `realm run inspect` prints them as `Failed tries:` and shows Realm's attempt number in a drive failure's line, and `get_run_state` shows it as `attempt`, beside the model client's `attempts_sdk`. For provider modules, `@sensigo/realm-cli/agent` exports `LlmClock`, whose new `retry` member is a `ModelRetryPolicy`, and `ProviderCapabilities` gains `handlesRetries`.
- **`realm listen` names its callback refusals in a `400`.** A request that names a callback address is answered `400` with `callback_not_enabled`, or with `callback_refused` and a `reason` of `malformed`, `too_long`, `scheme`, `userinfo`, `not_allowed` or `no_key`. Changed: `realm listen 400`.
- check_quotes now reads some quotes not_found that read found before, on purpose: part of a number with a mark on it (`5` in `-́5`), part of a number whose digits a spacing accent separates (`1` in `1´000`), part of a number after a dash outside the Basic Multilingual Plane (`5` after U+10D6E), two words that only U+FEFF separates, and a skip onto the sentence after an initialism (`…the U.S. The…`) (#845).
- check_quotes reads more skips as not_found, on purpose: one across a blank line under a line that does not end a sentence, a clause or a table row, onto a piece whose first word, past one opening mark, or one clause number or list mark followed by at most one opening mark, does not begin with a capital letter; an item whose list mark has no blank after it (`-the`); a `|` that ends a prose line; a `:` between two digits across a line break; and a `.` after a word with no letter or digit (`§. Keep`). A stitched part found in two places is placed where its sentence ends when the rest of the quote still follows it, so fewer quotes are marked `cut_short` (#845).
- check_quotes reads a quote that cuts a contraction ending in `'t` or `'nt` (`CAN` in `CAN'T`, `can` in `can´t`, `did` in `did'nt`, `t make` in `won't make`) or that starts or ends at a hyphen breaking a word across a line (`paid` after `un-` ending a line) as not_found, on purpose; so does a quote beside such a hyphen where it breaks no word (`and long-term liabilities` after `all short-` ending a line, or the line after a heading `4. RENT-`) (#845).
- check_quotes reads `cut_short` one way in every state: a reformatted quote or a stitched part that stops where the document has its own stop and then a lowercase letter or a digit is now marked, and so is an exact quote that carries whitespace or an invisible character after its stop; an exact quote that ends an abbreviation, an initial, an initialism or a word with no letter or digit (`Clause No.`, `e.g.`, `U.S.`, `20 °.`) is no longer marked (#845).
- check_quotes gives a not-found quote's `nearest` without a word or number the piece it covers cuts at either end, judged as exact judges a quote's edges and never starting right after an apostrophe inside a word, and keeps a number's sign; it is now given between two dashes and withheld when nothing whole is left; its warning cuts a long quote and a field label before a letter or symbol the cut would split (an accented letter, a joined emoji), not inside it, unless one alone runs from its start past the 80th character; and a source or candidates step whose output is not an object with fields is refused with words saying what it gave and to start a new run (#845).
- **`BY_SOURCE_CLASSES` gains `key`**: a name known from the server's key the caller presented, worded "from the server's key". `Attributed.by_source` and `validateDriver` accept it. Realm 0.50.0 shows such a name, on a record it reads, as a recorded name that cannot be printed; it does not refuse the record.
- **`realm serve` starts with named keys and no `REALM_SERVE_TOKEN`.** With neither, its refusal now reads `Error: REALM_SERVE_TOKEN is not set and there is no named key.` and names `realm serve key add <name>` as a way out. Its `Authentication:` line names the key file when a key works.
- **New in the command line: the `realm serve key` commands.** `realm serve key`, `realm serve key --help`, `realm serve key help`, `realm serve key help <command>`, `realm serve key add`, its argument `realm serve key add <name>`, its options `realm serve key add --expires` and `realm serve key add --help`, `realm serve key list`, `realm serve key list --help`, `realm serve key remove`, its argument `realm serve key remove <name>`, and `realm serve key remove --help`. See [Named keys](docs/reference/cli/realm-mcp-and-serve.md#named-keys).
- **New in the command line: `realm serve key add`'s limit options.** `realm serve key add --read-only`, `realm serve key add --allow`, `realm serve key add --workflows` and `realm serve key add --watch`. See [A key's limits](docs/reference/cli/realm-mcp-and-serve.md#a-keys-limits).
- The test runner's `runFixtureTests`, given a registry from another Realm release, now refuses it; before, it copied the registry's entries silently (#828).
- In the library, `WarningCode` gains `FIELD_TYPE_MISMATCH`.
- In normal mode, `get_run_state`'s step view and a failed drive's cost show their price sources as `run_cost` does: the home folder in a price file's path is no longer replaced with `[REDACTED]` there (it never was in `run_cost`).
- When values are withheld, `get_run_state`'s step view and a failed drive's cost show as its shape only the text that can carry a run's data or a person's name, and keep their numbers, times and other words; the prompt fingerprints (`prefix_sha256`, `prefix_parts`) are shown as their shape; the receipt names why in `values_cause`, and its `shaped` list names each shaped step field.

### Fixed

- get_run_state's steps page and the run's cost count no longer count a reclaim's audit entry as an attempt.
- The project code's hashes (each module's entry file, its folder's files and the signals) are now taken in the process that loads the code, before it loads it: a module's own file just before it first loads, the other files when a sweep of their folder first finds them, the signals once. A long-running server now records the files as it loaded them, not as they are later, with three exceptions listed under "What a run records" in the project-extensions reference; after a module's import fails, its folder is read again when it is retried (#828).
- check_quotes reads each character by Unicode's rules: an invisible character or a mark can no longer split a number or a word, U+FEFF is invisible like a zero-width space, a spacing accent between two digits joins them, the sets of capitals, lowercase letters, spaces and line breaks follow Unicode's properties in every plane, the list, opening and closing marks follow Unicode's punctuation classes with a short named list, and initialisms such as U.S. do not end a sentence (#845).
- **Every `realm` command, and `realm mcp` and `realm-mcp`, now close the store when they end or are stopped.** Commands that ended through an exit call or a stop signal, `realm agent` after every run among them, left `realm.db-wal` and `realm.db-shm` beside the store, holding the newest runs. Deleting those two files lost the runs with no error. `realm db check` and the `--check` of `realm mcp` and `realm serve` no longer leave an empty pair behind. Exit statuses are unchanged. The files page, `realm db check` and the `realm db` page now say never to delete or separate the two files.
- **Ctrl+C and Ctrl+D work in `realm workflow run` while no question is open.** While a step or a cleanup step ran, the first press did nothing, and a later question ended the command with `ERR_USE_AFTER_CLOSE`. Now the command stops at once, says what was cut and which commands finish it, and sends the stop signal to what the step started. Ctrl+C ends it by SIGINT (a shell shows 130); Ctrl+D ends it with exit code 1.
- **`realm agent` says what a stop cut.** A cleanup or ordinary step cut by Ctrl-C, SIGTERM or SIGHUP is named, with the commands that finish it. After an agent step whose result is already saved, the drive no longer waits 5 seconds to end.
- **The lines for leaving a `realm workflow run` prompt give `realm workflow register <path>` first when the workflow is not registered** (part of #742), since `advance`, `respond` and `drain` are refused without it.

## [0.50.0] — 2026-11-17

### Upgrading

**1. The agent no longer answers gates by default in an app without forms, through `realm serve`, or through a program that builds its server per HTTP request or passes `statelessHttp`.** If an agent answered gates for you there, start the server with `--gate-answers permitted` (`REALM_MCP_GATE_ANSWERS=permitted` for `realm-mcp`; `gateAnswers: 'permitted'` in a program that embeds Realm). The tool the agent then gets no longer asks the app to have you approve each call, as the old default's tool did. Code that reads `offered` from `GATE_ANSWERS_VALUES`, `GateAnswers`, `AnswersRow` or the `realm/gate_answers` capability reads `permitted` now. See [The agent no longer answers gates by default](docs/guides/upgrade.md#the-agent-no-longer-answers-gates-by-default).

**2. `register` and `watch` refuse an `input_map` path that can never be found.** Run `realm workflow validate` on each file, or `realm workflow validate --registered <id>` on each stored workflow, and write the path the refusal names. Such a path never found a value. A stored copy keeps running as it was until you register it again.

**3. A `gate:` block on a step that declares no gate trust is refused when the file is loaded.** Set `trust: human_confirmed` on the step, or remove the block, as its refusal says; `realm workflow validate --registered <id>` reports a stored copy.

**4. The store file moves to format version 2.** Stop every `realm listen`, `realm agent`, `realm serve` and MCP server (supervised ones too), run `realm db migrate` (it copies the store into `~/.realm-backups/`, beside the home, first; it re-checks every evidence entry's hash and, if one differs, stops and leaves the file as it was; it records the migrate there), then `realm db check`, then start them again. A 0.49 process still running when the file is migrated cannot use the store afterwards: its next call fails and records nothing (a command prints `This store was migrated by a newer Realm: its schema is version 2 and this Realm writes version 1. Upgrade Realm to read or write it.`; an assistant connected through `realm mcp` may be told only to try again); `realm db migrate`, when a schema step is pending, refuses to run while any process still has the store file open, and changes nothing, so stop them first; an older Realm refuses a version-2 file and changes nothing. To go back, run `realm db restore <backup>` with this Realm, then reinstall the older Realm; writes made after the backup are not in the restored file, but are in the copy it keeps of the file it replaced. A file that is already migrated can instead be stepped back without losing a run: `realm db migrate --to 1` (see [Going back without losing runs](docs/guides/upgrade.md#going-back-without-losing-runs)). See [A store version change](docs/guides/upgrade.md#a-store-version-change).

**5. `register` and `watch` refuse a `when` condition that cannot work as written, because of what it reads or compares.** Run `realm workflow validate` on each file, or `realm workflow validate --registered <id>` on each stored workflow, and fix the condition the refusal names. A stored copy keeps running as it was until you register it again.

**6. `register` and `watch` refuse a webhook `params_map` that names a parameter a closed `params_schema` does not have, or leaves a required one unfilled.** Run `realm workflow validate` on each file with a `trigger:` block, or `realm workflow validate --registered <id>` on each stored one, and fix what the refusal names. Such a trigger's requests that passed its filter were refused: all of them for a required parameter left unfilled, and those carrying a misnamed parameter's value. A stored copy keeps running as it was until you register it again.

**7. Answer or let open Slack questions expire before you upgrade.** A question open at the upgrade may get a repeated reminder or escalation when its agent restarts (the 0.49 reminders and escalations left no record).

**8. `register` and `watch` refuse a template filter Realm does not have, an argument no value accepts, or a templated field that is not text.** Run `realm workflow validate` on each file, or `realm workflow validate --registered <id>` on each stored workflow, and fix what the refusal names. A stored copy keeps running as it was until you register it again.

**9. If a template showed a declared secret through a filter, find the runs that hold it, then rotate it.** If a workflow template showed a declared secret through a filter (`upper`, `lower`, `capitalize`, `title`, `truncate`) before this version, the filtered form reached the question or the prompt (see Fixed). After item 4's migration, run `realm db check --project <your project folder>`: it names each stored run that holds such a form, and the field that holds it. Rotate those secrets and purge those runs: a run still waiting at its question is answered first (`realm run respond <id> --gate <gate id> --choice reject`; `realm run inspect <id>` shows the gate id, and the stored question as it was opened — the filtered form included), a run still in progress is abandoned first (`realm run abandon <id>`), then `realm run purge <id> --force`; until the run is purged the scan names the same form again, at the answered question's `evidence seq <n>: gate_message`. Run it before you rotate: it looks for your current declared values. Values under 8 characters, and forms made by `replace` or `split`, are not found. A form sent to a model provider or posted to Slack is not stored here: if such a template ran as an agent step's prompt or a Slack-notified gate, rotate that secret regardless.

**10. Slack's reminder and escalation count from when the question was posted, and a reminder from an agent that does not read replies gives the command.** A `realm agent` that restarts no longer restarts their clock. The reminders of a gate's own `reminder_seconds` keep their times, counted from when the gate opened. A `realm agent` started again that uses the stopped agent's question post may send one catch-up reminder or escalation at once, also for a question with no `reminder_seconds`; the 0.49 reminders left no record, so the first start after the upgrade can repeat one. When the agent does not read replies in the thread (no `app_token` or `signing_secret`), its reminder and escalation say so and give the `realm run respond` command where they said "Please respond.".

**11. In Slack, a question that names who may answer can be answered only by them.** When a gate has an `owner` or the new `answerers`, a reply in the thread counts only when it comes from one of them, by Slack member ID. A question whose `owner` is a handle such as `@ana`, a user group or `@here`, and that lists no `answerers`, can no longer be answered in Slack. Before you upgrade, answer or finish open Slack questions that have such an owner; after it, answer them with `realm run respond`. Write the person's member ID (`U…`), list member IDs in `answerers`, or remove `owner` so that the project's `answerers`, or without them anyone in the thread, can answer. When the project's realm.yaml has a Slack notifier that reads replies, `realm workflow validate` names each such gate, and `validate --strict` and `register --strict` now fail on one.

**12. `register` and `watch` refuse an approval question or `display` path that can never be found, and an approval question path that may be missing unless `| default` fills it.** Run `realm workflow validate` on each file, or `realm workflow validate --registered <id>` on each stored workflow, and fix what the refusal names. A stored copy keeps running as it was until you register it again.

**13. A bare number or true/false given to `| default` keeps its type, in stored workflows too.** If a template follows one with a filter that takes only text, quote the fallback (`default: '0' | upper`). `realm workflow validate` (`--registered <id>` for a stored one) names such a chain in an approval question, `display`, a prompt or step instructions when the workflow declares the path's shape; look for one yourself in paths it lists as not checked.

**14. `register` and `watch` refuse a prompt or step instructions path that can never be found.** Run `realm workflow validate` on each file, or `realm workflow validate --registered <id>` on each stored workflow, and fix what the refusal names. A stored copy keeps running as it was until you register it again.

### Added

- **`--shutdown-grace <seconds>` on `realm serve` and `realm listen`**: how long requests being answered get to finish after Ctrl+C or `SIGTERM`; 30 by default; 0 to 2147483.
- **A health address on `realm serve` and `realm listen`**: `GET` and `HEAD` `/health`, without a token, `200` `{"status":"ok"}`, and `503` `{"status":"shutting_down"}` once the program is asked to stop.
- **`--shutdown-drain <seconds>` on `realm serve` and `realm listen`**: how long the program keeps serving, with `/health` answering 503, after Ctrl+C or `SIGTERM` before it stops accepting connections; 0 by default.
- **A caller of `realm listen` can read a finished run's declared result**: `result_map` in the `trigger:` block (`shared_secret` workflows only), `status_path` and `token` in the `202` and in a repeated event's reply, and `GET`/`HEAD` `<path>/runs/<run id>` with `Authorization: Bearer <token>`. (`WebhookTrigger`'s `result_map`)
- **A caller of `realm listen` can ask the reply to wait for the run**: a `POST` that starts a run of a workflow with `result_map` and sends `Prefer: wait=N` is answered `200` with the result once the run ends, or with the `202` and the phase reached when the run stops at a person's gate, its process exits, N seconds pass or `realm listen` is stopped; the wait never stops the run. `--max-wait <seconds>` caps N (25 by default; 0 turns waiting off), and `--max-waiting <n>` how many requests wait at once (5 by default, and always fewer than `--max-concurrent`). Waiting requests are answered at the first Ctrl+C or `SIGTERM`, before any `--shutdown-drain` (with `--shutdown-grace 0` and no drain they are cut, as every request being answered is).
- Docs: a compatibility page, [what a release keeps, how a change is announced, and the road to 1.0](docs/reference/compatibility.md).
- **A run store can keep claim leases.** `RunStore` has a new optional property, `leases`: a store without it, or with `null`, keeps none, as before, so a store you wrote needs no change. Realm refuses a `leases` that is neither `null` nor a lease port with `VALIDATION_OPTION_INVALID`, naming `store.leases`. `@sensigo/realm-store-sqlite`'s store keeps claim leases in `claim-leases/` in the Realm home, as locks the operating system lets go of when the program holding one ends; no Realm command takes one yet. `@sensigo/realm-testing` adds `leasePortContract`, `LEASE_PORT_LAWS` and `createLeaseDouble`. The lease port may still change until the claim window's last unit ships. Its types are `@beta` while the claim window settles: `LeasePort`, `LeaseHold`, `LeaseHoldResult` and `LeaseUnavailableReason` (with `LEASE_UNAVAILABLE_REASONS`).
- **A run a store returns can carry the facts about its claims' leases** (`lease_facts`, optional): `@sensigo/realm-store-sqlite` attaches them, and `InMemoryStore` does when given a lease port; a store without leases needs no change. `classifyClaim`, `describeClaimHolder` and `classifyInProgressClaims` take or return a lease fact for a claim that names a lease, and are unchanged for any other. No Realm command takes a lease yet. `advanceRun`'s `onTaken` and `onNotRecorded` receive the run's re-read snapshot, with its lease facts, as an optional last argument, `composeWaysAt` takes `lease_facts` in its input, and `drainFinalizers`' result carries the run's `snapshot`. Its names: `LeaseFact`, `LeaseFacts`, `LeaseProbeReason` (with `LEASE_PROBE_REASONS`), `Unleased`, `leaseFactOf` and `leaseFactsOf` (whose `port` argument is `@beta`); `Snapshot` and `StoreSettlement` carry `lease_facts`, `writtenSnapshot` takes them as a third argument, a `held_elsewhere` refusal's facts (`FactsByCode`) carry the lease's fact, and `AdvanceRunOptions`' `onTaken` and `onNotRecorded` are given the snapshot as their last argument.
- **A drive can take a step's claim under a lease it holds, and give it back.** `RunStore.claimStep` takes an optional last argument, a lease the caller holds. A store with `leases` writes it in the claim as `lease: { id }`, and accepts each lease for one `claimStep` call only. A store without `leases` is never given one, so a store you wrote needs no change. Two new engine functions take and give back such a claim: `claimStepForDrive` and `releaseDriveClaim`. No Realm command calls them yet. A claim a gate keeps while it waits for a person names no lease. `@sensigo/realm-testing` adds `leasedClaimContract` and `LEASED_CLAIM_LAWS`. Its names are `@beta`: `claimStepForDrive`, `releaseDriveClaim`, `ClaimStepForDriveOptions`, `ReleaseDriveClaimOptions`, `DriveClaim` and `DriveRelease`; a stored claim (`ClaimRecord`) may hold `lease: { id }`.
- **`executeChain` can save an agent step under a claim the caller already holds.** Its new option `heldClaim: { hold }` names the lease under which `claimStepForDrive` took the step's claim. The step is saved under that claim, and no second claim is taken. If the step's claim no longer names the lease when the answer is saved, the answer is not saved and the call is refused. The steps the chain runs after it take their own claims. `WaysContext`, the context `composeWaysOn` and `admitWay` take, gains the matching optional member `held_claim: { step, lease_id }`. No Realm command passes it yet. `ExecuteChainOptions`' `heldClaim` is `@beta`.
- **Who may answer in Slack is checked, and recorded.** Every answer now records how it was let through (`admitted_by`), and a Slack answer also the account Slack reports for the reply. When a question names who may answer, a reply from anyone else is refused with `STATE_ANSWERER_MISMATCH`: nothing is written, and the sender gets a private note saying who can answer. A gate's new `answerers` names more member IDs; the project's `notifiers.slack_gate.config.answerers` answers questions that name no one. `@sensigo/realm-testing`'s settlement laws gain one: a refused answer leaves the record unchanged. (#603) In the library: `AdmittedBy`, `ChannelEvidence` and `AnswererMismatchFacts` are new; `EvidenceSnapshot` gains `admitted_by`, `AnswerFacts` `channel_evidence`, `GateConfig` and `PendingGate` `answerers`, `SettlementResult` `allowed` and `sender`, `SubmitGateOptions` `channelEvidence` and `projectAnswerers`, `ErrorCode` and `ErrorFactsByCode` `STATE_ANSWERER_MISMATCH`, and `SettlementRefusalReason` `answerer_mismatch`.
- Deprecation warnings have one place: one line on the error output per retired thing per command, with an identifier that never changes, never in the main output; over the stdio MCP server also the protocol's log notification. The first is REALM-D001, the gate-answers value `offered`: the program says it as it starts, before any app connects, so its line goes to the error output only (see [Compatibility](docs/reference/compatibility.md)). (`RealmMcpServerOptions`' `deprecationNotifications`)
- The CLI's commands, flags and exit codes and the reply codes of `realm listen` and `realm serve` are listed in one committed file, `packages/cli/src/inventory/kept-surface.txt`, which the test suite regenerates from the code and compares; an entry changed since the last release must be named under `[Unreleased]`, or a test fails. The kept surface of the [compatibility page](docs/reference/compatibility.md) is now checked, not only promised.
- **A run store can keep an outbound ledger** (issue #597): `RunStore` has a new optional property, `outbound`, a ledger of the reminders and the escalation of a run's open question, which a sender leases and then marks sent or failed; a store without it, or with `null`, keeps none, so a store you wrote needs no change. `InMemoryStore` keeps one unless it is built with `outbound: null`. `@sensigo/realm-testing` exports its laws, `outboundLedgerContract` and `OUTBOUND_LEDGER_LAWS`. `realm agent`'s Slack reminders use it (below). Its types are `@beta`: `OutboundLedger`, `OutboundEntry`, `OutboundEntryView`, `OutboundLeaseRequest`, `OutboundMarkRequest` and `OutboundResult`.
- Each published release's export files and stored runs, and the shapes its loader gives the example workflows, are recorded from the published package into `packages/cli/src/corpus/<version>/` (0.49.0's now), and the test suite reads them back with the current store, importer and loader and requires the same shapes; an intended change lands as a reviewed exception file, and a release whose recording was forgotten turns a test red at the next release cut. The compatibility page's promise on stored data is now checked, not only kept by care.
- **The store file's format version 2** (issue #597): one new per-run table, `outbound`, where `realm agent` records the Slack reminders and escalation it sends. `realm db migrate` moves a 0.49.0 home's file to it, a new home is created at it, `realm run purge` deletes a run's `outbound` rows with the run, and `realm db check` reports rows whose run is gone.
- **The SQLite store keeps the outbound ledger** (issue #597): the run store of `@sensigo/realm-store-sqlite` has an `outbound` ledger, kept on its file's `outbound` table, which passes every law of `outboundLedgerContract`; `realm run purge` counts its rows in the bytes a dry run shows, and `realm agent`'s Slack reminders use it (below).
- **`realm agent` records its Slack reminders and escalation** (issue #597): before it posts one it leases it in the store's outbound ledger, and it marks it sent once Slack took it (failed when the channel is gone or archived), so two agents on one question, or a restarted one, post each reminder once; any other post Slack did not take is tried once more when its lease ends. A `realm agent` started again that uses a stopped agent's question post sends one catch-up reminder, for the latest one that came due if it was not sent yet, for any gate (never the reminder that says the time ran out). `realm run inspect` prints `Reminders:` and `Escalation:` lines after the open question, and `realm run list` `reminders:` and `escalation:` on a `gate_waiting` row, counted from the ledger: sent, skipped, not confirmed, failed. Nothing is written to the run. The text of `REMINDER_BASIS_CLAUSE` (core) is now `reminders are sent only while a realm agent attends this question, or realm listen --send-reminders is running`: the line beside it says what was recorded.
- `WaysContext`, `composeWaysAt` and `submitHumanResponse` take an optional `disclosure` set, and `pendingGateQuestion` an optional set, so a program that composes ways, answers a question or renders the fallback question masks each value before its template filters run.
- **`realm db check --project`** `<dir>`: names the stored runs that hold a changed form of a declared value.

- **`realm listen --send-reminders`** (issue #597): every 60 seconds, `realm listen` posts the due Slack reminder or escalation of each waiting question whose `realm agent` has stopped, into the question's own thread, through the store's outbound ledger, so it and an agent that comes back do not both post a reminder once it is recorded. A post Slack does not take because of a Slack-wide problem pauses that workflow's reminders, and `realm listen` checks Slack again after 1, 2, 4 … up to 30 minutes.
- The library's public interface is decided on purpose and kept by tests: every public declaration of `@sensigo/realm` and `@sensigo/realm-mcp` is tagged `@public` (or `@beta` while it settles) and listed with its declaration in a committed API report the test suite regenerates and compares; a public declaration refers only to public types (a member or parameter marked `@beta` may refer to `@beta` ones); a tagged declaration changed since the last release must be named under `[Unreleased]`, or a test fails. Names without a tag stay importable until 1.0 and may change in a minor release.
- The types the library's public declarations referred to without exporting them are now exported, so a program can name them: `Base`, `ClassifiableRun`, `DeclaredNames`, `ExpireGateDelta`, `KIND`, `MemberKind`, `OpenGateDelta`, `RateLimiter`, `ReleaseStepDelta`, `RunRecordFieldProblem`, `STORED_FILE_CLASSES`, `SettleGateDelta`, `SettleGuardDelta`, `StepMeta` and `StepScopedKind` from `@sensigo/realm`, and `FailedAttemptStoreLike`, `LockRetries`, `OperatorRoute` and `TraceBufferLockProfile` from `@sensigo/realm-mcp`; `classifyRunHealth`'s options are named `ClassifyRunHealthOptions`.

- `@sensigo/realm/internal` and `@sensigo/realm-mcp/internal`: each exports everything its main entry exports, from the same files, so a class is one object whichever entry imports it. Nothing moves: the main entries are unchanged before 1.0 (the compatibility page's road to 1.0 says what moves then).
- The library reference: six pages under `docs/reference/library/`, one per job Realm supports, generated from the `@public`/`@beta` tags with each declaration and its description; a promised name without a description, or missing from its page, fails a test.

- `PartialWayRenderer` and `withLibraryWords`: a program that renders a reply's ways supplies the verbs it wants and completes the map with Realm's own words, so a verb Realm adds later renders until the program writes its own; `WayRenderer` stays the complete map Realm reads. The compatibility page now says a promised list of words may gain a member in a minor release; a switch over one keeps a default branch.
- **`realm db restore <backup>` puts a backup back in place of the store file.** It checks the backup before it touches the home, refuses while another process has the store file open, keeps the file it replaces in `~/.realm-backups/` as `realm-before-restore-<UTC time>.db`, never applies a stale write-ahead log to the restored file, and says how the runs of the two files differ. It also restores into a home with no store file, and over a store file that cannot be read as a store, which it first copies as it was into `~/.realm-backups/`. New: `realm db restore`, its argument `realm db restore <backup>`, `realm db restore --help`, and the `ErrorCode` member `STATE_STORE_RESTORE_REFUSED`. See [`realm db restore`](docs/reference/cli/realm-db.md#restore).
- **`realm db migrate` backs up by default and records each upgrade.** With neither `--backup <path>` nor `--no-backup`, it copies the store file before a schema step into `~/.realm-backups/`, the folder beside the home (made owner-only), as `realm-v<from>-to-v<to>-<UTC time>.db`. Every migrate that runs a step appends one line to `~/.realm-backups/migrations.jsonl`: the time, the home, the schema versions before and after, the copy's path and the Realm version that ran it. See [`realm db migrate`](docs/reference/cli/realm-db.md#migrate).
- **`realm db migrate --to` steps the store file back to an older schema version and keeps every run** (#616): after a backup, as a forward migrate makes one, it undoes the format steps above the version given, one at a time, each in its own transaction; it refuses, before any change, a step that cannot be undone; each step's line says what it dropped; the step back is recorded in `migrations.jsonl`, and the last line prints the command that installs a Realm that writes that version. Run it with the Realm that wrote the file. Version 2's step back drops the `outbound` table, the record of the reminders and escalations `realm agent` or `realm listen --send-reminders` sent.

### Changed

- **The screens name the Slack account that answered, as Slack reports it.** `realm run inspect`'s answer line, which said '(not stated)', and the outcome sentences and the thread's receipt, which named no one, now name the account Slack reported for the reply. The MCP answer instruction offers `responded_by` for the person's own name; a value wrapped whole in `<` `>`, as the placeholder is, records no name. (#603)
- **By default, an agent can no longer answer a gate through Realm's MCP server, in any app.** In an app that shows forms nothing changes: the person answers in the app's form. In an app without forms, on `realm serve`, and in a program that builds its server per HTTP request or passes `statelessHttp`, the agent no longer gets the answer tool: a person answers in a terminal on the server's machine with `realm run respond`, and the start line, and a line when such an app connects, say so. `--gate-answers permitted` (`REALM_MCP_GATE_ANSWERS=permitted`, `gateAnswers: 'permitted'`) lets the agent answer, as `offered` did; `offered` still works and prints a line saying it is now called `permitted`. Changed lines: the start lines, `--check`'s value lines and the words of its value gap, the bad-value refusal, the form-wait refusal's value, both commands' `--help`, and `realm serve --dev`'s answer-tool warning, which now prints only under `permitted`. Library: `GATE_ANSWERS_VALUES`, `GateAnswers` and `AnswersRow` name `permitted` in place of `offered`; `AnswersRow` has no `fallback`; `effectiveGateAnswers()` and the `realm/gate_answers` capability read `permitted`. `RealmMcpServerOptions`' `gateAnswers` reads `permitted` (`offered` still works) and gains `onSessionWithoutForms`.
- **`realm serve` and `realm listen` exit with code 1 when they had to cut requests that were still being answered**; 0 when none was cut.
- **A second answer that is not recorded is now told whose answer stands, on every door:** the choice, the name as stated, where it came from and when. A same choice no longer prints a success line. Slack no longer says "Try again" for an answer that can never be recorded. `realm run inspect` and the run view show when the answer was given. A stated name is now shown in double quotes, with a `"` or `\` inside it written `\"` or `\\`, on `realm run respond`'s `Responded:` line, `realm run inspect`'s `Answer:` line and the `realm workflow run` prompt's closing line: a script that looks for `answered by alice (as stated)` must look for `answered by "alice" (as stated)`. Data: the not-recorded reply's `outcome` gains `attempted_choice` and, for a name that cannot be printed, `by.name_absent`; an answer after a time limit ended the run now gets an `outcome`; an `outcome`'s `by.name` is read as the answer view reads a name (without spaces at either end, cut at 200 characters and marked `…[truncated]`, left out when blank); the library's conflict reply carries `refusal`; `get_run_state`'s `answers[]` gain `at`. `Outcome` gains `attempted_choice` and `name_absent: 'name_unreadable'`.
- **BREAKING for programs that use Realm as a library: `renderOutcome` (`@sensigo/realm-mcp`) takes the words a door names doors with as its second argument, and the `question_closed` person notice carries the winning answer as `outcome` in place of `choice` when the question was answered elsewhere.** `ASSISTANT_DOOR_WORDS`, exported beside `renderOutcome`, gives the assistant's words. Core exports `instantText`, `readStatedAnswerer`, `quoteStatedName`, `endedRunWayOutOf`, `UNSHOWABLE_NAME` and the type `OutcomeDoorWords`.
- **`/health` is taken.** `realm listen` now refuses to start a workflow whose path is `/health` (its `trigger.path`, or the default path of a workflow with the id `health`), and on `realm serve` a `GET` or `HEAD` to `/health` no longer reaches the MCP endpoint.
- **A repeat of an event inside the duplicate window now names the run** (`run_id` and `run_phase`) instead of answering the bare `{"status":"deduplicated"}`; a `GET` or `HEAD` that ends in `/runs/` and a run id in lower case no longer gets `405`: it is a read request and answers `403` unless it carries a valid code.
- **Realm's Slack question post now says when the question closed.** When a question `realm agent` attends is answered, from Slack or anywhere else, or its time runs out, or the run stops, the post's line on how to answer becomes the closing line; the thread still gets its own. A `realm agent` restarted while a question is open uses the same post instead of posting again, and listens on its thread when a listener is set. It finds the post through a file in `~/.realm/slack-posts/`, deleted when the question closes. The Slack guide gives the few cases where it posts again, or the file stays. A post sent with only `webhook_url` is not edited.
- Packaging: every published package now carries the Apache License 2.0 text as its `LICENSE` file (0.49.0 and earlier named the licence in package.json only).
- **BREAKING: a `gate:` block on a step that declares no gate trust is refused when the file is loaded.** Realm never opened such a gate, so the approval it described asked no one; 0.42.0 to 0.49.0 accepted it with a warning. Set `trust: human_confirmed` on the step, or remove the block; on a guard or finalizer step, move the block to the auto or agent step that needs the approval and set the trust there. Upgrading: `realm workflow validate --strict` on 0.49.0 already fails on every such file, and `realm workflow validate --registered <id>` reports a copy registered before this release; that copy keeps running as it was, and registering it again needs the fix.
- **BREAKING: `realm workflow validate`, `register` and `watch` refuse an `input_map` path that can never be found**, with its line and the right spelling (for example `steps.propose.output.amount_cents`, written as `context.resources.propose.amount_cents`). Such a path never found a value: the step received nothing for that key. A path that may be absent gets a warning, and `validate` lists a path into data the workflow declares no shape for, such as a handler's output, as not checked (`not_checked` in `--json`). Running a workflow is not refused; `realm workflow run`, `realm agent` and `realm listen` print these as warnings. Upgrading: `realm workflow validate --registered <id>` reports a copy registered before this release; that copy keeps running as it was, and registering it again needs the fix. `loadWorkflowFromFileWithDiagnostics` and `loadWorkflowFromStringWithDiagnostics` take the names a project declares (`DeclaredNames`) as a third argument and return the paths they could not check (`notChecked`: `NotCheckedPath`, with its `NotCheckedWhy`).
- **BREAKING: `realm workflow validate`, `register` and `watch` refuse a `when` condition that reads a path that can never be found, or that compares a gate's answer with a choice the gate does not offer**, with its line and a did-you-mean (for example `approve.choice == 'refnd'`: "Did you mean 'refund'?"). Such a condition never worked as written. A path that may be absent gets a warning, and `validate` lists a condition on data the workflow declares no shape for as not checked; `not_checked` entries in `--json` now carry `surface`. Running a workflow is not refused.
- **BREAKING: `realm workflow validate`, `register` and `watch` refuse a webhook `params_map` that names a parameter a closed `params_schema` does not have, or that leaves a required parameter unfilled**, with its line and, for a misspelt name, a did-you-mean. `realm listen` answered `400 params_invalid` to every request that passed its filter when a required parameter was left unfilled, and to each one carrying the value of a name a closed `params_schema` does not have. A name an open `params_schema` does not list gets a warning. `realm listen` is not changed: it mounts such a file and prints each finding as a warning.
- `realm workflow validate`, `register` and `watch` warn when the handler or adapter a step needs is not one the project provides, naming what it does provide and, when one is close, a did-you-mean. Such a step was blocked when it ran (a cleanup step was left pending), with no word at load. It is a warning, not a refusal, because another runner may provide the name; `--strict` fails on it, as on any warning.
- **BREAKING: `realm workflow validate`, `register` and `watch` refuse a template filter Realm does not have, a filter argument no value accepts, and a templated field that is not text**, with the line and, when one is close, a did-you-mean. Such a template failed or misrendered when the step ran; `validate` crashed on an agent step whose prompt was not text, or whose filter argument made its render throw. Running a workflow is not refused.
- **BREAKING: `realm workflow validate`, `register` and `watch` refuse a path in an approval question or a step's `display` that can never be found, and a path in an approval question that may be missing, unless `| default` comes first in its filters and the filters after it take its value**, with the line and a did-you-mean. Without a value, such a question did not open, or showed the placeholder as written when it had a filter. A path in `display` that may be missing gets a warning. Running a workflow is not refused.
- **BREAKING: `realm workflow validate`, `register` and `watch` refuse a path in a step's prompt or instructions that can never be found**, with the line and a did-you-mean. A path there that may be missing gets a warning. A path written as `when` or other tools write it (`review.risk`, `steps.review.output.risk`, `$settlement.…`, for a step of the workflow) is refused with the right spelling; a placeholder that starts with none of these, nor `context`, `run` or `workflow`, is not checked, as text for the model. Such a path reached the model, or the gate's opening reply, as written. Running a workflow is not refused.
- **`| default: 0` gives the number 0, and `| default: true` the value true, so a filter that needs a number can follow it**; in quotes the fallback stays text, as before, and so does a leading-zero spelling such as `007`. A bare number prints the way that number prints: `default: 1.50` prints `1.5`, `default: 2e3` prints `2000`, and a whole number of more than 15 digits can lose its last digits, so quote a long code. A text filter after a bare number or true/false (`default: 0 | upper`) no longer applies; `realm workflow validate` reports it in an approval question, `display`, a prompt or step instructions where the workflow declares the path's shape.

- **Slack reminders count from the question's post** (issue #597): the reminder of a gate with no `reminder_seconds` and every escalation are counted from when the question was posted in Slack, not from when `realm agent` attached, so a restarted agent keeps their times; a restarted agent that uses the stopped agent's question post sends at most one catch-up, the latest reminder or escalation that came due, for any gate (never the reminder that says the time ran out). A reminder or escalation from an agent that does not read replies in the thread says `Realm is not reading replies in this thread right now` and gives the terminal command. The reminders of a gate's own `reminder_seconds` keep their times.
- In the library, `WarningCode` gains the codes of the checks above: `INPUT_MAP_PATH_UNCERTAIN`, `INPUT_MAP_PATH_UNRESOLVABLE`, `WHEN_PATH_UNCERTAIN`, `WHEN_PATH_UNRESOLVABLE`, `WHEN_CHOICE_NOT_OFFERED`, `PARAMS_MAP_UNKNOWN_PARAM`, `PARAMS_MAP_UNDECLARED_PARAM`, `PARAMS_MAP_REQUIRED_UNMAPPED`, `HANDLER_NOT_PROVIDED`, `ADAPTER_NOT_PROVIDED`, `TEMPLATE_FILTER_UNKNOWN`, `TEMPLATE_FILTER_ARGUMENT`, `TEMPLATED_FIELD_NOT_TEXT`, `GATE_ANSWERER_NOT_SLACK_ID`, `TEMPLATE_PATH_UNRESOLVABLE`, `TEMPLATE_PATH_NO_DEFAULT` and `TEMPLATE_PATH_UNCERTAIN`.
- **`realm db migrate` now refuses, when a schema step is pending, while any other process has the store file open**, with the new `ErrorCode` member `STATE_STORE_IN_USE`, and changes nothing; before, it carried on and the other process failed at its next call. While it runs, a Realm command started on the same home waits about 5 seconds, then fails as busy. Neither flag is no longer refused: it makes the default backup.
- The library reference's index: the first sentence of every promised name now says what it is for, in a reader's words; a first sentence that carries an issue number, a design label, a date or a shouted word, or runs over 200 characters, fails the reference's test.

### Fixed

- **A Slack reminder posted after the computer slept says how long the question has really been open (issue #964).** Before, the reminder that came due during the sleep was posted late with the age it had when it was due ("open for 10m" on a question three hours old), and on Windows every missed one was posted at once. Now, within a minute of waking, only the last one that came due is posted, once, with the true age; the later ones stay on their planned times. A reminder at most a minute late reads as before. A question that closes at its time limit (`on_expiry`) gets no plain reminder and no escalation once that limit has passed when the reminder would be posted, only its closing line and, if its own time has come by then, the reminder that says the time ran out. When the reminder and the escalation would read the same (the gate names no owner), only the first of them is posted.
- **`realm serve` and `realm listen` stop when asked (issue #960).** Before, one connection that had sent nothing kept either program running after Ctrl+C or `SIGTERM` until it was killed. Now a connection waiting between requests is closed at once, a connection that has not sent a request yet gets up to 5 seconds, and requests being answered get time to finish before they are cut. A second signal cuts everything at once, and a connected MCP client's notification stream is closed at once; that is not a cut request.
- Hardening: when the output goes to a file or a pipe, what a program started by a step's handler prints there is hidden as the handler's own prints are: `realm agent`, `realm run drain`, `realm run advance`, `realm run respond` and `realm workflow run` run their work in a second process and keep the first to do the hiding. A program the command did not wait for that still holds the output open five seconds after the command's work ends is stopped, and Realm says so on its error output.
- `realm workflow run`: after Ctrl-Z and `fg` at a prompt, the prompt takes keys again (it was redrawn but took none).
- **`realm listen --sweep-expired-gates` is lighter and its passes no longer overlap (issue #963).** Before, every pass read every run in the store, and a pass could start before the last one had ended. Now a pass reads only the runs waiting at a gate, and a pass that is still running when the next is due is followed by one more, not by several. A gate a pass has read is still carried out when its time arrives.
- A command whose output goes to a pipe no longer loses what it wrote last when the program reading the pipe falls behind — `realm workflow test` kept only its first 64 KB and lost its own result lines: the command now waits for the reader, as the five commands that run their work in a second process do (the Hardening line above). `realm mcp`'s channel is not changed. One case stays: a program a handler started that writes to the same output and is still running when the command ends can still cost the command's last lines (#947).
- Hardening: `realm run export` and the MCP run state's drive failures check what a provider module wrote in a usage record's `cache_requested`, `cache_requested_source`, `cache_requested_by` and `endpoint` when it is not one of Realm's own words, and count it on the export's receipt; `endpoint` is bounded at the write as `model` is, and every other field a module writes is kept only in its shape (a count a whole number, a date a date) or dropped; a record's `provider` is always the drive's word (`module:<file>`): a module's declared provider name no longer appears on its records. Its requests are priced as before, by the model name they report, except those it reports at the provider's own address (`endpoint: default`), where the declared name used to pick the price list's provider — those are no longer priced. A negative `uncached_input_tokens` from a misreporting gateway is now dropped instead of stored.
- **A `display` template's filters now work** (for example `{{ key_changes | bullets }}` in example 08): in `realm agent`'s result line and gate print, `realm workflow run`'s gate print, and the Slack post, where a value shows as its shape. Before, a placeholder with a filter was shown as nothing (an empty line where it stood alone). `default` fills a missing value; otherwise a path that finds nothing is still shown as nothing, and a filter that cannot apply to a value that is there leaves the placeholder as written (or, where values show as their shapes, the shape of a value that is not a list or a map). `display` values are masked before any filter runs.
- A value Realm hides (a declared secret; for the model also an environment value or a credential-shaped value), shown in a template through a filter such as `upper`, `lower` or `truncate`, reached a gate's question and a model's prompt in its filtered form, because the mask ran after the filter; and a span mark planted inside a value passed an MCP reply's mask and a tool result's on its way to the model, because marks were stripped after it. Both are closed: the value is masked before its filters run, at every place a template is rendered, and marks are stripped before any mask. A question opened before this version keeps the text it was opened with until it is answered, and the release notes' Upgrading section says how to find and rotate what was shown; a reply's `disclosure.hidden` counts what the reply's own mask replaced, not a marker a template rendered.

## [0.49.0] — 2026-11-11

### Upgrading

**1. Your runs move into one SQLite file (issue #616).** Every `realm` command and the `realm-mcp` server now keep runs, the workflow registry, replays, failed attempts, trace buffers and `realm listen`'s duplicate-webhook marks in `realm.db` in the Realm home. The first command on a home that still holds the old JSON folders (`runs`, `workflows`, `replays`, `dedup`) refuses with one line — `This Realm keeps its store in realm.db and does not read the old JSON directories (…) in <home>. Move them out of the home, then import what you want to keep with save() or realm run import.` (the store's sentence; its own code spans dropped here) — and creates nothing. Stop every Realm process, move the four folders out of the home, register your workflows again from their source files, then `realm run import <moved>/runs`. The procedure, with what is not carried over, is [Move your runs into the SQLite store](docs/guides/upgrade.md#move-your-runs-into-the-sqlite-store).

**2. Node 22.22.3 or a later 22.x release, or Node 24.15.0 or later.** The store uses Node's built-in SQLite at those versions; on an older Node the first command stops with one `Error:` line that ends with the floor's words, `Realm's store needs Node 22.22.3 or a later 22.x release, or Node 24.15.0 or later.`

**3. Five packages at one version.** `@sensigo/realm-store-sqlite` is published with the others and installed for you by `@sensigo/realm-cli` and `@sensigo/realm-mcp`; `npm ls @sensigo/realm` must still show one version.

**4. The former `gc` and `reconcile` subcommands of `realm run`, and the former `migrate` subcommand of `realm workflow`, are removed.** A script that calls one now stops with `error: unknown command '<name>'` on stderr and exit code 1; what they did is done by the store (one transaction per write) and by `realm db migrate`.

**5. Restart a `realm listen` that is already running when you upgrade (issue #600).** A `realm listen` from before this version, on `auto` (its default), still passes `--cache-gaps` to the `realm agent` it starts for each delivery, which this version's `realm agent` refuses as an unknown option, so its drives stop until it is restarted. The upgrade guide's last step, restart what is running, covers it.

### Added

- **`realm agent` caches the stable start of each agent step's prompt on Anthropic.** The start runs up to the prompt's first placeholder whose value can differ between runs; Realm sends it as a text block of its own, marked with the drive's one lifetime, and the rest after it. A blank start or a blank rest is never sent as a marked block. The JSON retry and a repair attempt send the same start. Put fixed text first in a prompt to cache more of it. (#600)
- **OpenAI gets a cache key.** On OpenAI's own endpoint, Realm sends `prompt_cache_key` — the SHA-256 of the prompt's stable start — on every request of a step, under every `--prompt-cache` setting but `off`; on another endpoint (`--base-url` or `OPENAI_BASE_URL`) only for a setting you state. It is a hint: OpenAI caches by its own rules. (#600)
- **OpenAI GPT-5.6 and later cache only each step's fixed part.** At OpenAI's own address, Realm marks the fixed instructions and the stable start of the prompt of each step without tools, for 30 minutes (the one lifetime Realm can ask OpenAI for; `short` and `long` both ask for it). It asks OpenAI to write only up to the marks, so the rest of the prompt is not written at the cache price. Steps with tools are left to OpenAI's own caching. (#896)
- **`--prompt-cache off` turns OpenAI's caching off on GPT-5.6 and later** at OpenAI's own address: nothing is written or read. (#896)
- **`--prompt-cache auto` chooses for OpenAI GPT-5.6 and later too,** at OpenAI's own address. A step without tools asks for 30 minutes or for no caching, by that step's own earlier runs and your price file's `cache_read` and `cache_write` rates. Without usable prices it asks for 30 minutes when any of the last five gaps is under 27 minutes, and for no caching otherwise. Steps with tools are left to OpenAI's own caching. (#896)
- **An MCP `run_step` entry carries `stable_prefix`: `{ chars, unit: 'utf16', sha256 }`.** A client cuts the `prompt` it received at `chars` and checks the SHA-256 of that start against `sha256`, so it can cache the same start with its own provider. It is absent when Realm cannot vouch for it. See [Cache a step's prompt over MCP](docs/guides/cache-an-mcp-step-prompt.md). (#600)
- **On a custom endpoint, a 400 that names Realm's cache fields drops them.** When a gateway refuses `cache_control` or `prompt_cache_key` by name, Realm sends the request again once without its cache fields, strict structured output as it was sent; when that works, every later request of the drive goes without them, the record says so (`cache_controls_rejected`; on Anthropic such a request records no ask, since it asked for nothing) and `realm run inspect` prints `the endpoint refused the cache fields (400)` with how to stop sending them. On a provider's own endpoint nothing changes. (#600)
- **Each request whose prompt was split records the split:** `prefix_sha256`, `prefix_chars`, `prefix_parts`, `cache_marked`, `request_strict_sent`, `cache_controls_rejected` and `cache_key_sent`. `realm run inspect` adds `cached head: <n> characters (marked: …)` for a head that was marked or keyed, and the store contract (`USAGE_RECORD_ROUNDTRIP`) holds every one. (#600)
- **Every request Realm's Anthropic and OpenAI providers make records what it sent, not only one whose prompt was split:** `prefix_parts` and `request_strict_sent`, and `cache_marked` when a part carried a marker or the key. Anthropic's tool-loop final request is the one exception. `prefix_sha256` and `prefix_chars` stay on a split request only. `CacheMarkedPart` gains `conversation`: the marker Anthropic's tool turns put on the conversation so far. (#600)
- **`UsageRecord` gains `reference`:** a step's first request in a drive carries a copy of the first request of the same step's last call on the run's record, when an earlier drive made that request on this version or later, with `from: 'run'`; when the run's record holds none, a copy from an earlier run of the workflow, with `from: 'earlier_run'`. The store contract (`USAGE_RECORD_ROUNDTRIP`) holds it. (#600)
- **A step's first request is compared with an earlier run.** When its own run holds nothing earlier for the step, `realm agent` copies the same step's request from the most recent earlier run of the workflow in the last 7 days that lists the step as completed, failed or in progress, and `realm run inspect`'s miss line says so. A tool step's first request and a request OpenAI caches by its own rules are not compared with an earlier run. (#600)
- **A cache miss can name a changed agent profile.** When the first difference on the record is the system text and both requests' agent profiles are known and differ, `realm run inspect`'s miss line says the profile changed, and `cost.misses` carries the cause `agent_profile` (the first difference on the record, never a proven cause). (#600)
- **`UsageRecord` gains `request_in_call`:** each request `realm agent` records says its place, from 0, in the call to the provider that made it, and the store contract (`USAGE_RECORD_ROUNDTRIP`) holds it. (#600)
- **`UsageRecord` gains `response_id`:** each Anthropic request records the id of the answer (`msg_…`), kept only when it starts with `msg_`, is at most 256 characters and has no control character, and the store contract (`USAGE_RECORD_ROUNDTRIP`) holds it. (#600)
- **Core exports `normalizeResponseId`,** the one check a request's `response_id` passes. (#600)
- **`UsageRecord` gains `cache_diagnostics`:** what a request asked Anthropic about a cache miss and what Anthropic answered, in closed words and numbers with the checked id it named, and the store contract (`USAGE_RECORD_ROUNDTRIP`) holds it. (#600)
- **`realm agent` and `realm listen` take `--cache-diagnostics on|off`.** On by default at Anthropic's own address: Realm asks Anthropic why a request missed the cache, and each request that asks leaves a short-lived fingerprint at Anthropic. (#600)
- **`realm run inspect` adds a line under a step's cost for each request that missed the cache.** The line names the first difference on the record, a pause longer than the entry's lifetime, or that the record shows no difference (never a proven cause), and what the miss cost when your economics file prices it. (#600)
- **Core exports `CostMiss`, `CacheMissCause`, `CACHE_MISS_CAUSES`, `CacheMissRule`, `CachePredecessorPlace`, `CacheLifetimeSource` and `CACHE_LIFETIME_SOURCES`.** (#600)
- **The composed cost view gains `CostView.misses`.** Numbers and closed words only. (#600)
- **`cost.misses` gains `provider`:** what Anthropic itself said about a cache miss, beside Realm's own reason; `realm run inspect` prints it on the miss line. (#600)
- **Core exports `discloseSplit`, `discloseSplitSize`, `discloseLeaf` and `renderStepPromptWithBoundary`,** with the types `DisclosedSplit`, `DisclosedSplitSize`, `StableBoundary`, `CacheSizeBlock` and `CacheLayoutBlock`, and `isSizeBlock`. (#600)
- **`ProviderCapabilities.promptCache` may be `'provider'`** (the service caches by its own rules; the OpenAI providers declare it), and **`capabilities()` carries `endpoint`** (`default` or `custom`), resolved once from the SDK client. A provider module may declare `'provider'`. (#600)
- **`callStepWithMeta` and `callStepWithTools` take `cachePrefixChars`,** where the prompt's stable start ends; the prompt is still sent whole, so a provider module that ignores it sends what it always sent. (#600)
- **`McpNextAction` gains `stable_prefix`.** (#600)
- **The composed cost view gains `CostView.cache_head` and `CostView.cache_fields_refused`, and `CacheRequestedEntry.key_sent`.** Numbers and closed words only. (#600)
- **`CACHE_AUTO_RATES` gains `cache_write`.** (#896)
- **`CacheRequestedEntry` gains `provider`.** (#896)
- **Core exports `chooseAutoOneLifetime`,** `--prompt-cache auto`'s rule for a provider with one cache lifetime. (#896)
- **An MCP reply is kept at or under 40,000 characters when shortening its lists can make it fit
  (issue #872).** `get_workflow_protocol`, `list_workflows` and `start_run_batch` shorten nothing
  yet, and a step's prompt or schema is never shortened. When a reply would pass the ceiling, its
  longer lists are shortened — `next_actions` beyond the first, and on `get_run_state` the run's own
  lists and its other lists, then `params`, replaced by its size, then the steps' detail it was
  asked for — and each says how many it left out (`next_actions_more`, `steps_more`, …); the head an
  agent acts on and every other field stay as they are. When nothing can make it fit, everything
  Realm can shorten in it is cut to its least, and the reply says so: a text reply in its first
  line, any other in the first item of `warnings` — which part is too long, that nothing in it is
  shortened, or how long it still is. Names in a reply's sentences stop at ten, then say how many
  more; steps refused the same way share one clause (at most ten clauses, then a count);
  `run_health` keeps ten findings of a kind and counts the rest; a failed drive's request list keeps
  three. `get_run_state` takes `step_names` (only the named steps' detail) and `cursor` (the next
  page of steps, from `next_cursor`); a refused cursor is `VALIDATION_CURSOR`. `create_workflow`'s
  refusal says each fault once: steps with the same fault share one line, and each other fault has
  its own line until the lines reach 8,000 characters; one last line then counts the rest and names
  three of their steps. A terminal reason or an unknown key over 500 characters is named by its
  length. The store contract gains `EVIDENCE_WRITE_ORDER`.
- **One composer for a gate's question, on every surface (issue #729 PR-4).** `realm run`,
  `realm run inspect`, `realm agent`, Slack, and the MCP replies and form now show a gate's question
  through core's one composer (`composeQuestionView`), over the gate disclosed for who reads it.
  Closes #722.
- **The asked person's notices (issue #729 PR-4).** Core composes what a person is told about their
  question — opened, reminded, expired, recorded, late, refused, closed — as data (`PersonNotice`,
  `composePersonNotice`), and `realm agent`'s Slack posts render it. The post has four parts: the
  gate, the question with the step's output below it, how to answer, and — when it was cut — the
  command that shows the whole output. How to answer is one `realm run respond` command, not one per
  choice; when Realm listens in the thread, the post says so first. When the question closes
  without an answer in the thread, the thread says so. Text from the workflow and the agent is shown
  as written in Slack (`<`, `>` and `&` are escaped); an `owner` written as a Slack mention still
  pings.
- **`WorkflowCopyFault` is exported from `@sensigo/realm`.**
- **Each model request `realm agent` records carries a `request_id` (issue #715).** It is a random
  UUID that Realm mints for the request, stored with it in the step's evidence and in a failed
  drive's `usage`. It is not the model service's own request id: Realm replaces any `request_id` a
  provider module returns. The store TCK's `USAGE_RECORD_ROUNDTRIP` law now holds every store to
  round-tripping it, so a store that drops a request field it does not know fails the law.
- **`realm workflow validate`, `register` and `watch` say how big each agent step's fixed part is, which steps share it, and whether it can be cached (issue #600).** Each agent step gets a `cache:` line: the size of the text it sends ahead of its input on every call, the other steps with the same fixed text, and, with a minimum, whether it is long enough to be cached at all. No model is called and no key is read. Four flags: `--provider`, `--model` (it needs `--provider`, and its minimum is read from your economics file), `--floor` (a minimum of your own) and `--ratio` (your own characters per token). `validate --json` gains `cacheability`.
- **A run store's clock (issue #715).** `@sensigo/realm` exports `Clock`, `createSystemClock`,
  `systemClock`, `takeReading` and `floorAtHolder`. `JsonFileStore` and `InMemoryStore` have a
  `clock`, the time they stamp their writes with; `InMemoryStore` takes one:
  `new InMemoryStore({ clock })`.
- **Test clocks and test locations (issue #715).** `@sensigo/realm-testing` exports
  `settableClock`, `steppingClock`, `countingClock`, `createTestLocation`, `createTestHome`, and the store contract
  `storeClockContract` with its laws `STORE_CLOCK_LAWS`. A test location's clock is the file
  `.realm-test-clock` beside its `runs/` folder. A store opened on a copy of a test location in
  another folder refuses with the new code `STATE_TEST_CLOCK_FOREIGN`.
- **A store's clock runs waits, and says when one fails (issue #715).** `systemClock`'s `at` runs a
  function at its time; it threw before. A function that fails goes to the program's sink, which
  `setClockErrorSink` sets and `clockErrorSink` returns; with none set, it is thrown again as an
  uncaught exception. The `realm` command and the `realm-mcp` server set one that prints the error's
  message. A test location's clock runs such functions too, in every program that has its store
  open.
- **What a reply's time stands on (issue #715).** An MCP reply judged on a test clock carries
  `as_of_basis: "test_clock"` in its `basis`, and the `realm` command and the `realm-mcp` server say
  once, on standard error, that they opened a store at a test location. `judgedSnapshotOf(reply)`
  returns the record and the time a library reply was judged on, so a program writes its words
  about the reply without reading the run again.
- **The finding `record_stamped_ahead` (issue #715).** A run whose last change is stamped more than 5
  seconds after the reader's clock is reported, with both times. It does not select a run in
  `realm run list --stuck`.
- **`poll_reason` on an MCP reply that waits (issue #715).** It says which deadline set
  `poll_after_ms`: `gate_expiry`, `claim_deadline` or `fixed`.
- **New exports (issue #715).** `@sensigo/realm` exports `setClockErrorSink`, `clockErrorSink`,
  `takeRawReading`, `floorAtRecord`, `parseStamp`, `formatInstantWords`, `isIdleForCleanup`,
  `judgedSnapshotOf`, `reminderScheduleOf`, `reminderScheduleWords`, `withTestClockNotice`,
  `testClockNoticeLine`, `markTestClock`, `isTestLocationClock`, `clockBasis`, `waysStoreOf`,
  `recordStampedAheadOf`, `CLOCK_READ_CLASSES`, `RUN_HEALTH_KINDS`, `RUN_HEALTH_STUCK_EXCLUDED` and
  `REMINDER_BASIS_CLAUSE`, and the types `ClockReadClass`, `Listing`, `CreateResult`,
  `StoreSettlement`, `OpeningGate`, `SealRunDelta`, `ReminderSchedule` and `ReminderOccurrence`.
  `storeClockContract` gains the laws `READ_AT_CAPPED`, `READS_ONE_READING` (in
  place of `READS_SPEND_NO_READING`), `SNAPSHOT_AT_SOUND`, `SETTLE_ONE_READING`,
  `OPEN_GATE_MINTS_AT_AT`, `LATE_ANSWER_ONE_WRITE`, `SEAL_RUN_ONE_WRITE` and
  `KEYED_FIRST_CREATE_ONE_READING`; `runStoreFidelityContract` gains `DRIVE_FAILURE_KEEPS_ITS_FENCE`.
- **When `realm agent` or `realm listen` drives a step that calls tools, it now asks Anthropic to cache the step's fixed instructions and the conversation so far at each turn, so a turn can read what the turn before wrote once that part reaches the model's minimum.** The request a step makes after using up its tool calls is sent with no cache marker. `--prompt-cache off` sends what it sent before. A workflow whose every agent step calls tools no longer refuses `--prompt-cache`. **Upgrading:** a gateway or proxy that rejects `cache_control` now also fails steps that call tools, which worked before; run with `--prompt-cache off`. (#899)
- **`DedupStore`, `ReplayStore`, `ReplayRecord` and `ReplayStepResult` are exported from
  `@sensigo/realm` (issue #616).** `DedupStore`'s `check`, `record` and `cleanup` return promises.
- **`classifyRegisteredCopy`, `workflowNotFoundError`, `legacyCopyError`, `newerCopyError` and
  `storedCopyFaultError` are exported from `@sensigo/realm` (issue #616).** They judge and refuse a
  registered workflow copy that has no file, with the words a copy with a file gets.
- **The store contracts mark a skipped case with `skipped: true`.** `FencedTraceBufferContractCase`, `RunStoreFidelityContractCase` and `SettlementContractCase` gain it; a skipped case's name still says why. Register such a case as a skip in your test runner. (#616)
- **`fencedTraceBufferContract` checks that `sealFenced` evaluates its fence on a step with no line:** a refusing fence must reject, and nothing is sealed. (#616)
- **`runStoreFidelityContract` gains the law `CREATE_REPORTS_CREATED`, and `storeClockContract`'s
  adapter gains `recordsDeletionTime` (issue #616).** The law's four cases check that a create says
  whether it made a new run: `created: true` for a create with no idempotency key, for a key no run
  holds, and for a keyed create with `onTerminalMatch: 'rerun'` over an ended run, which makes a new
  run, with a different id, whose `rerun_of` names the run it replaces, in the result and when `get`
  reads it back; `created: false`, returning the live run, for a second create with the same key
  while the first run is live. A store whose `create` leaves `created` out now fails the law. A
  create resolves `{ record, at, created }`: a store that resolves another shape fails the case in
  the law's own words. `READS_ONE_READING` counts `deleteAllForRun` on its own, on the `clock` route: one reading
  when the adapter sets `recordsDeletionTime`, none when it does not. A store whose delete stamps
  the time of the deletion sets the field; set for a store with no `deleteAllForRun`, the
  `READS_ONE_READING` case fails.
- `InMemoryStore` (in `@sensigo/realm-testing`) gains `seed(record)`: a test plants a run record as given, replacing any stored run of its id — a fixture channel, never an import (#616).
- **`@sensigo/realm-store-sqlite` is published** from this release on, with the other packages: the SQLite-backed stores — runs, duplicate-webhook ids, workflow definitions, failed attempts, replays and trace buffers — in one `realm.db` file in the Realm home. You do not install it yourself. (#616)
- **`realm db backup <path>` copies the store file** by SQLite's `VACUUM INTO`, converts the copy to WAL, checks it (`PRAGMA quick_check`) and refuses a path inside the Realm home or one where anything exists; restoring is a documented procedure, never a command (#616).
- **Two error codes for it: `STATE_STORE_BACKUP_REFUSED`** (a path inside the home, where anything exists, or that cannot be created; a home with no store file, or an empty one; a copy that fails or cannot be written, with nothing left at the path) **and `STATE_STORE_BACKUP_UNVERIFIED`** (the copy fails the quick check; the copy is kept and the store file named as possibly damaged) (#616).
- **`realm db migrate --backup <path> | --no-backup` upgrades the store file**: a backup first (or none, stated), then each pending schema step in its own transaction, checked, one line each, stopping at the first failure with the file at the last completed version; then every run stamped by another phase derivation re-stamped with the current one, and the count said (#616).
- **Two error codes for it: `STATE_STORE_MIGRATE_REFUSED`** (a home with no store file, or an empty one; nothing is created or copied) **and `STATE_STORE_MIGRATE_FAILED`** (a schema step failed; the line names the version the file is at, and the backup's path when one was made) (#616).
- **`realm db check [--json]` reports on the store file without writing it**: SQLite's integrity check; the file's settings, version and schema, and whether Realm can write to it; every run's stored record (evidence hashes, phase stamp, key hash, filter columns, placeholders); and the tables against each other (the purge counter, rows whose run is gone, workflow pointers, workflow version hashes). Each problem comes with its reason, along with each check it stopped and what this version does not check; exit 0 only when every check ran and found nothing (#616).
- **One error code for it: `STATE_STORE_CHECK_REFUSED`** (a home with no store file, or an empty one; nothing is created) (#616).
- **`realm run import <path…>` brings Realm's JSON run records and exports into the SQLite store:** one line per file (`imported`, `unchanged`, `diverged`, `purged`, `legacy`, `not_a_run`), a run already stored is never overwritten, and the exit code is 1 when any file read `diverged`, `purged`, `legacy` or `not_a_run` (#616).
- `@sensigo/realm-mcp/home` exports `createRealmMcpServerOnHome({ home?, … })`: it opens the Realm home's SQLite store once for the process and serves the MCP tools over it, returning `{ server, close }`; the `realm-mcp` command uses it. `createRealmMcpServer` with four injected stores is unchanged and loads no SQLite.
- **`--prompt-cache auto` chooses per step.** Each step without tools takes the lifetime its own earlier runs pay for, read from the store when the drive starts, so a drive you start yourself gets a measured choice too. A step that calls tools asks Anthropic for 5 minutes. `realm listen` no longer measures gaps of its own. (#600)
- **`callStepWithMeta` and `callStepWithTools` take `cacheChoice`,** a cache lifetime chosen for that call; a provider module that ignores it sends what it always sent. (#600)
- **BREAKING — restart a `realm listen` that is already running when you upgrade; a drive you start yourself asked for 5 minutes every time; a step without tools that has earlier runs now asks for what its gaps pay for, and with no price file for 1 hour when a recent gap is under 54 minutes, else for no caching. `cache_auto.basis` no longer has `listen_trigger_gaps` or `listen_gaps_unreadable`. Restart a `realm listen` that is already running when you upgrade: if it is on `auto` (its default), it still passes `--cache-gaps` to its agents, which `realm agent` now refuses. (#600)
- **`ANTHROPIC_WORKSPACE_ID` names the Anthropic workspace for a key that is not tied to one.** Anthropic refuses every request of such a key, for example one made in the Claude Console without picking a workspace, unless the request names a workspace. With the variable set, `realm agent` sends it on every Anthropic request. When Anthropic still refuses for the workspace, `realm agent` stops at that first refusal and prints a second line saying which setting to set and where the Console shows the ID. (#1122)

### Changed

- **Every `realm` command keeps its store in `realm.db`**, one SQLite file in the Realm home (`~/.realm/realm.db`): runs, the workflow registry, replays, trace buffers, failed attempts and `realm listen`'s dedup marks. The first command on a home that still holds the old JSON store's folders (`runs`, `workflows`, `replays`, `dedup`) refuses with one line — `This Realm keeps its store in realm.db and does not read the old JSON directories (…) in <home>. Move them out of the home, then import what you want to keep with save() or realm run import.` (the store's sentence; its own code spans dropped here) — and creates nothing. The `realm` command needs Node 22.22.3 or a later 22.x release, or Node 24.15.0 or later. (#616)
- **`realm run purge` deletes on the store**, in bounded batches; the force line also reports what `realm.db` gave back on disk (`realm.db shrank by <bytes>`, a floor), copies in backups made before the purge are untouched, a blocked run keeps every row, and the log is reset once at the end — when another process was using it, one line says so. (#616)
- `realm-mcp` prints its start line only after its store opened; a store that cannot be opened is one line, `realm-mcp: <reason>`, and exit 1, never a stack trace.
- **Every `realm` command that meets the store busy beyond its budget prints one line** — `The store was busy for 5 s: another writer held it. Nothing was written. Try again.` — and exits 1. (#616)
- **BREAKING: on OpenAI GPT-5.6 and later at OpenAI's own address, the record and `capabilities()` state the ask:** `cache_requested: 'lifetime'` with `cache_lifetime_s: 1800`, `cache_marked` with `system` and `prompt`, and `promptCache: { lifetime_s: 1800 }`. (#896)
- **BREAKING: `--prompt-cache` with `--provider openai` is accepted** by `realm agent` and `realm listen`: the setting decides whether the cache key is sent. The start line says what OpenAI is sent, per endpoint and setting, and `realm listen`'s caching line names the key. (#600)
- **`realm workflow validate`, `register` and `watch` count the stable start of each step's prompt in its fixed part**, so their sizes grow. Two steps share a whole fixed part only when their prompts also start the same way. (#600)
- **`--prompt-cache auto` now chooses from the prices in the runner's price file
  (`runner.cache.economics`); Realm uses no price of its own for the choice.** With measured gaps, each cached lifetime is costed only when the file states its
  rates, and an option the file cannot cost is never chosen. When the file cannot price the choice —
  no file, a file that cannot be read or is not valid, no entry for the model, an input price of 0,
  or no read rate or no write rate for either lifetime — `auto` asks for 1 hour when any of the last
  five gaps is under 54 minutes, and for no caching otherwise. Each request's record
  (`cache_auto.prices`), `realm run inspect` and `get_run_state` say which happened
  and why. **Upgrading:** with no usable price file, a drive `realm listen` starts no longer asks for 5 minutes, and
  it asks for 1 hour on some gap patterns where it asked for no caching before. A file without a
  1-hour write rate never asks for 1 hour, and one without a 5-minute write rate never asks for 5
  minutes. A file that gives only a single `cache_write` rate, or prices input at 0, is treated as
  not able to price the choice. Key the file by the id you pass to `--model`. (#898)
- **Two or more steps that cannot run here for a missing handler or adapter are said in one sentence
  (issue #872).** The MCP replies' `context_hint` gives their count first, then each missing handler
  or adapter with at most three of the steps that need it and how many more (at most ten, then how
  many more), the way out once — `load the missing extension` when one handler or adapter is
  missing, `load the missing extensions` when several are — and `See engine_runnable in
get_run_state.` It repeated one whole sentence, way out included, for every step. One step keeps
  its sentence. The error reply of the call that attempts one such step counts them too. Each
  `engine_runnable` entry refused for a handler or adapter (`get_run_state`,
  `describePending`) carries `requirement` (`kind`, `name`) beside `basis`. A step or handler name
  over 500 characters is named by its length in these sentences and in the CLI's lines for a step
  that cannot run.
- **BREAKING — a gate's question is cut to the view budget when it opens (issue #729 PR-4).** A
  gate's question longer than the view budget is cut when it opens, with a line saying so; the
  step's whole output still goes ahead on approval. The budget is 600 characters for the message and
  the step's output together. When the message alone is longer, its long values are cut first,
  sharing the room so that short values stay whole — unless a declared value appears anywhere in the
  message, or the room left is too small to show any of a value: then the message is cut only as a
  whole, so no part of a declared value is left and no value disappears without a trace. After that
  the step's output is cut, then the message. Values the project declares secret are masked before
  anything is cut. The stored `resolved_message` is the question as shown.
- **BREAKING — `display` shapes the step's output wherever a gate shows it (issue #729 PR-4)**, also
  when the gate has a `message`; before, only `realm agent`'s terminal read it, and only for a gate
  with no message.
- **BREAKING — a gate with no `message` shows no question (issue #729 PR-4).** Its step's `prompt` is
  no longer rendered as the question: `gate.display` is absent from the MCP replies, and every
  surface shows the step's output as the gate's body.
- **BREAKING — Slack threads name no operator command (issue #729 PR-4).** A refused answer, a late
  answer, an expired question and a run an answer ended are told in the person's words; the
  commands (`realm run drain --expired`, the run's ending) are printed where `realm agent` runs.
- **The Slack reminder and expiry durations read `1h 5m`, `12m` or `42s` (issue #729 PR-4)**, the
  forms `realm run drain` uses, instead of whole minutes.
- **The engine takes the host's disclosure set (`disclosure`) on `executeStep`, `executeChain`,
  `advanceRun` and `executeEngineStep` (issue #729 PR-4).** Realm's own commands and MCP server pass
  theirs; without it, a gate's question is stored as rendered and never cut.
- **The economics file may carry `min_cacheable_tokens` in a model's entry (issue #600). This is a one-way door.** A realm older than this release refuses a file carrying it, on every run's price line: upgrade every realm that reads the folder before adding it.
- **`realm run export`'s third line says what it counts, and names `--accept-partial-disclosure` once (issue #879).** It opens `masked in the file:` (it was `masked:`): its counts are what the file hides, not what the lines printed above it hide. When the flag wrote a run that export refuses without it, the line ends `; written on --accept-partial-disclosure (refused without it)`; it ended `; shown on --accept-partial-disclosure`, and a run with no project said nothing of the flag. Where the run's manifest changed or could not be read, a question's clause before it reads `question: shown with what is known`; it named the flag too.

- **`PerRunArtifactStore.deleteAllForRun` takes an optional `{ expectVersion }` (issue #715).** The
  store that holds the run record refuses a run whose version differs with
  `STATE_SNAPSHOT_MISMATCH`, and deletes nothing.
- **BREAKING — `WorkflowError.timestamp` is removed (issue #715).** A library caller that read it
  gets `undefined`.
- **`realm run purge` reports a run that changed after it was selected as blocked, and keeps its
  run file (issue #715).** A resumed run keeps its sentence; any other change reads
  `changed_since_selected`. Files that an artifact store had already deleted stay deleted. The
  run's line then ends with
  `(<bytes> across <n> of its artifact stores were already freed before the refusal)`. A resumed
  run's line then leaves out "refusing to purge its trace buffer". As in 0.48.0, a run that owes a
  cleanup step is blocked as `drain_pending` after its trace files and refused answers were deleted,
  and a dry run lists it among the runs that would be purged.
- **BREAKING — a precondition or a guard (`abort_unless`) whose path starts outside the workflow's steps is refused when the workflow file is loaded (issue #933).** That covers a path on the run (`run`, `run.params.…`, `run.id`), the `input_map` form `context.resources.…`, and a name that is no step of the workflow. Such a check could never be read: the step stayed blocked, or the guard failed the run. Each refusal says what to write instead. For the run's input, declare it in `params_schema` to refuse a run that does not fit, or, on a step that depends on another, put the condition under `when` to skip it. A `when` that uses the `context.resources.…` form now says how to write the path, in place of telling you to add `context` to `depends_on`. A copy registered before this version keeps running as registered; `realm workflow validate --registered <id>` shows whether it would now be refused.
- **BREAKING — `FailedAttemptStore` is now an interface, and the file store that implemented it is
  `JsonFileFailedAttemptStore` (issue #616).** Code that wrote `new FailedAttemptStore(dir)` writes
  `new JsonFileFailedAttemptStore(dir)`. A value typed `FailedAttemptStore` has `append`, `read`,
  `deleteAllForRun` and `statAllForRun`; for `listOrphans`, type it `JsonFileFailedAttemptStore`.
  Errors that name the store now name `JsonFileFailedAttemptStore`.
- **BREAKING — `NewerDefinitionFacts.path` is optional (issue #616).** It is absent for a registered
  copy that has no file; code that reads it handles `undefined`.

- **BREAKING — every run store call returns the time it was judged at (issue #715).** `get`,
  `update` and `claimStep` return `{ record, at }`; `create` returns `{ record, at, created }`;
  `list` returned `{ snapshots, read_at, consistent_snapshot }` until `scan` replaced it in this
  release (below); `settleStep` returns its result with `at`. A store must have `clock` and
  `settleStep`: Realm refuses one without either with `VALIDATION_OPTION_INVALID`. `settleStep`
  takes no options, and a `seal_run` change takes no workflow. **Upgrading:** a store of your own
  reads its clock once per call; `InMemoryStore` and the store contracts show how. Its
  `settlementContract` adapter must supply `route`, which builds a store on a clock the case sets;
  the contract gains the laws `SEAL_RUN_NEEDS_NO_DEFINITION` and `ROUTE_CLOCK_IS_STORE_CLOCK`, and a
  store with neither `settleStep` nor `stampSeal` no longer passes with no cases.
- **BREAKING — the run store interface changes once (issue #616).** `RunStore.list()` is gone: it
  read the whole store in one call. In its place every store has
  `scan(filter, { pageSize, projection, after })`, pages of at most 1,000 records in id order;
  `resolveKey(workflowId, key)`, which says whether a run holds an idempotency key, only deleted
  runs did, or none has; `tombstonesSince()`, the horizon those answers reach back to; and
  `purgesRuns`, `true` for a store that deletes runs and keeps tombstones. Every store outside this
  repository that implements `RunStore` must add the four members. `InMemoryStore` has all four
  (`purgesRuns: false`; its horizon is the start of time, since it never purges).
  `runStoreFidelityContract` holds every store to the laws of paging, of the key's three-way answer,
  of the tombstones and of the horizon — the purge laws run only against a store with
  `purgesRuns: true`, which supplies the contract's `purge` adapter hook; a store whose `purgesRuns`
  disagrees with that hook fails the contract. `JsonFileStore` no longer implements `RunStore`.
  `realm run list`, `realm run reclaim`, `realm run cleanup`, `realm run drain`, `realm run purge`,
  `realm run migrate` and `realm listen` print what they printed.
- **BREAKING — Realm's functions that judge a run take the run as read (issue #715).** The engine
  reads time only through the store's clock. The functions that judge a run (`describePending`,
  `classifyRunHealth`, `classifyInProgressClaims` and the others `@sensigo/realm` exports) take what
  `store.get` returns, `{ record, at }`, in place of a record and a time; `applySettlement` takes
  `at`. These still take the time you give them, as a parameter `now`: `classifyClaim`,
  `computeClaimDeadline`, `computeGateDueState`, `dueExpiry`, `durationWords`,
  `endedRunWaysSentence`, `pendingCleanupLine`, `pendingCleanupSentence`, `pendingCleanupWay`,
  `sealRunLevel`, `terminalAnswerRefusalMessage`, `withEndedRunWays` and `withPendingCleanup`; and
  `composePersonNotice` (a reminder's event) and `describeAnswerEnding` (the answer) take it as a
  field `now`. A claim is stale at its deadline.
- **Every age and deadline people read carries its time (issue #715).** `realm run inspect`,
  `realm run list`, `realm run drain`, `realm run reclaim --all`, run health, the expiry line,
  Slack's reminders and `realm agent`'s question say, for example, `4h 12m ago
(2026-10-27T14:03:07Z)`, `in 5m (…)` or `EXPIRED 2m ago (…)`, judged at the time of the read. A
  time stamped after the read is said as such, never as a negative age. The reminder lines say when
  each reminder is scheduled; the `due` and `overdue` lines are gone, as nothing records a reminder
  as sent. Slack's reminders are written at the time each was scheduled for, and a restarted
  `realm agent` skips the ones it missed.
- **BREAKING — `realm run list`'s time column is the run's stored `updated_at`, in UTC with
  milliseconds (issue #715).** It was the time in this computer's local format. A script that
  parses the row must read the new form.
- **BREAKING — four signatures change (issue #715).** `PersonNotice` gains `since` and `deadline`.
  `expiryCarriedOutLine`'s sixth argument was `byThisCall` and is now the question's deadline, said
  beside the lag: `had expired 5m before this call (deadline …)`. `reminderScheduleWords(schedule)`
  is now `reminderScheduleWords(schedule, at)`. `realm agent`'s `startGateReminderTimers` takes the
  run as read, `{ record, at }`, in place of the gate.
- **An MCP reply that waits says check back at the next deadline (issue #715).** `poll_after_ms` is
  the time from the reply's `basis.as_of` to the next deadline after which the run changes — a
  question's that declares `on_expiry`, or a claim's — at least 1 s and at most 5 minutes; with no
  such deadline, 30 s. The await entry names the question's own deadline: as `until` when it is
  `until`, and as its own when another deadline sets `until`; a question that changes the run, and
  whose deadline sets `until` more than 5 minutes away, is handed over: tell the user to come back
  then.
- **`realm run cleanup` no longer abandons a run whose step still has a live claim (issue #715).**
  Each run is judged at the time of the read that found it.
- **BREAKING — `from_now` reads no clock (issue #715).** In a step's `prompt` and `instructions` it
  says how long before or after the reply's time the date is; in a gate's `message`, which Realm
  stores, it writes the date itself. `renderTemplate` takes the time to render at (`time`); with
  none, a `from_now` stays as written.
- **One function in core names realm's home (`~/.realm`, read when a command opens its stores) (issue #616).** A command run with `HOME` empty or not absolute now stops with one line instead of keeping its runs under the current folder; one run on an account with no home stops with the same line instead of a stack.
- **Every `realm` command opens its stores through one place, once per command; `realm serve` shares that one home across every request it serves (issue #616).** Nothing a command prints, creates or refuses changes, with one exception: on a copy of a test location, the commands that only read workflows or replays (`realm workflow list`, `realm workflow register`, `realm workflow watch`, `realm workflow validate --registered`, and `realm run diff` of two replays) now stop with the same clock refusal the run commands always gave there, because every command opens its home through the one door.
- **The `realm-mcp` command runs from its own file and opens `~/.realm` itself. It now keeps its store in `realm.db` there, as every `realm` command does; it needs Node 22.22.3 or a later 22.x release, or Node 24.15.0 or later, to start, and a home that still holds the old JSON folders is refused with the store's legacy-store line (`realm-mcp: This Realm keeps its store in realm.db …`) until they are moved aside (issue #616).**
- **BREAKING — `createRealmMcpServer` takes its stores (issue #616).** The library has no default store: pass `runStore`, `workflowStore`, `traceBufferStore` and `failedAttemptStore`, opened once per process; a JavaScript caller that omits one is refused at construction, before anything is opened. The published tool handlers require the stores their server passes them; a direct caller that omits one is refused by name.
- **An `'in-transaction'` adapter of `fencedTraceBufferContract` gives `fenceRuns` as `{ put, remove }`, without `readCount`.** Such a store reads its runs inside its own transaction, so the contract does not count them. (#616)
- **A damaged registered copy sends the operator to `realm workflow validate --registered <id>`** in the MCP server's way out (the operator's command on `realm mcp`'s and `realm serve`'s person line), also when the copy has no file (the SQLite store's copies); a copy that is not there says `realm workflow register <file>`, and so does a readable copy whose step a trust, precondition or input_schema check refused. (#616)
- **`realm run attempts`' ceiling note and `realm run export`'s help no longer name a "sidecar":** the store keeps a run's failed attempts as rows with a size ceiling; the export bundle's artifact labels and its `WAL steps` summary label are unchanged. (#616)

### Removed

- **BREAKING — `ExpiryReceipt.by_this_call` (issue #715).** A reply's `expiry` no longer has
  `by_this_call`: it could no longer be false. A late answer to a question another call had already
  expired is answered as any answer to an expired question is — not recorded, settled by timeout —
  without the line "… another call had already carried out its declared …".
- **The refusal reason `gate_expired_pending` (issue #715).** A late answer to a question whose time
  is up carries out its expiry in the same write.
- **BREAKING: `realm run gc`, `realm run reconcile` and `realm workflow migrate` are removed
  (#616).** They worked only on the JSON run and workflow folders, which the SQLite store replaces:
  on the store every write is one transaction, so a crash leaves no temp file and no orphan behind;
  a stale stored phase is re-stamped by `realm db migrate`; the holder of an idempotency key is
  derived at read, so there is no key index to rebuild; and a definition is registered from its
  source, so there are no definition files to back-fill. A script that calls one of the three now
  stops with `error: unknown command '<name>'` on stderr and exit code 1. With gc, the `run_absent`
  fence leaves the `FencePredicate` union (purge's `run_absent_or_terminal` stays, and the published
  trace-buffer contract passes on it) and `STATE_RUN_RESURRECTED` leaves the error codes.
- **No command reports "run files that could not be read" any more:** on the SQLite store a run is a row, so `realm run list`, `cleanup`, `reclaim`, `drain`, `purge` and `run migrate` print no such line, and `realm listen`'s sweeper logs no skipped files. (#616)

### Fixed

- **`realm listen` and `realm serve` refuse a bad option value when the command line is read,
  and say a failure to listen in one line (issues #944 and #949).** They refuse a bad `--port`,
  `--host`, `--dedup-store`, `--log-level` or `--sweep-expired-gates`. Before, a mistyped log level
  turned debug logging on, a mistyped dedup store selected the file store, a sweep interval of 0 or a
  word made the gate sweeper run about every millisecond, and on `realm listen` a bad port or host ended in a stack
  trace. A failure to listen is one line naming the host and the port: a port in use, permission
  denied, an address that is not the machine's, a name that cannot be resolved.
  `realm serve --port 0` now prints the port the system picked in its start line (it printed `:0`),
  and the start line writes an IPv6 host in brackets (`http://[::1]:3001/`; it was
  `http://::1:3001/`, which is not a URL).
- **A Slack post that is refused or does not answer within 30 s is reported, and the person's
  terminal way is printed (issue #729 PR-4).** `realm agent` names the cause
  (`Slack did not answer within 30 s`, `Slack refused the post: …`) and prints one
  `realm run respond` command per choice. Before, the person was never asked and the terminal said
  to use a command that was never shown. A rate limit within 30 s is retried once.
- **`realm workflow init` inside a project no longer writes a `realm.yaml` Realm refuses
  (issue #878).** When a folder above the new one holds a `package.json` or a `.git` — a local
  install, any git repository — it writes four files, leaving out `realm.yaml` and `.env.example`,
  and names the project's top folder, where Realm reads `realm.yaml`. Before, the first
  `realm workflow validate` there failed.
- Under `npx realm`, a log no longer hides the project folder: a variable whose value is the
  working directory (npm's `INIT_CWD` and `npm_config_local_prefix`, a CI runner's workspace
  variable) is not treated as a secret. The home folder stays hidden in a log.
- Hardening: `realm agent` now hides a declared secret in the spellings the MCP door already hid.
- **A step that uses tools records what its model requests cost (issue #610).** Each request such a
  step makes that gets an answer — every turn, the retry after a refused strict tool list, and the
  final answer — is kept on the step's record in the order sent, as for every other agent step,
  and a step that fails keeps the requests that had returned, including an earlier repair
  attempt's. `realm run inspect`, `get_run_state` and the run's `Cost:` line show it. Until this
  release such a step recorded nothing (the 0.46.0 notes said so). A provider module's
  `callStepWithTools` may return the new optional `usage` list on its result.
- **Two different model requests with the same start time and token counts are no longer taken
  for one (issue #715).** When a drive failed, `realm agent` decided whether a request was already
  on the step's record by its start time and token counts, so a second request that matched them
  was not attached to the failure and its cost was lost. It now compares the request's
  `request_id`.
- **A run started again under an idempotency key is stamped after the run it replaces when the
  clock stepped back by less than 5 seconds, and each `create`, `update` and `claimStep` of a store
  stamps from one reading of the clock (issue #715).**
- Hardening: a declared secret or an environment value that a step prints in pieces, or relays
  from a child program chunk by chunk, is hidden in a log as one value — when the pieces arrive
  within 200 ms, and unless another hidden value inside it ends before the pieces split.
- **A word that starts with `-` is refused as the value of `--model` (issue #920).** `realm agent`,
  `realm listen`, `realm workflow validate`, `register` and `watch` now refuse a value that starts
  with `-` (a lone `-` is accepted) as the value of `--model`; `--model --strict` used to take
  `--strict` as the model id and drop the flag, so a CI gate passed. Write `--model=<id>` for a
  value that starts with `-`. The same now holds for 20 other options that took any word:
  `--project` (on `workflow run`, `agent`, `run drain`, `run respond`, `run advance`, `mcp` and
  `serve`), `--extensions-module` (`run drain`, `mcp`, `serve`), `--workflow` (`run list`,
  `reclaim`, `purge`), `run export --out`, `run abandon --reason`, `run respond --by`,
  `run reclaim --step`, and `agent --params` and `--base-url`, and `db migrate --backup`.
- `realm run inspect`, `realm run drain` and `realm run resume` no longer list a step as something
  `realm run advance` runs without saying what it needs: when an owed step needs a handler or
  adapter other than the `filesystem` adapter and the `check_quotes` handler, which every Realm
  program has, the line names it before the command (issue #923).
- Two text scans that could take seconds on a hostile input (CodeQL #27, #28 — the sentence rule
  behind every realm sentence, and the e-mail scrub in stored error bodies) now run in one pass.
  What they match is unchanged; the tests compare the old patterns and the new scans on a
  generated corpus.
- The check that a sentence ends with a realm command no longer uses a regular expression that could
  take seconds on a hostile text (CodeQL #22); it tokenizes in one pass and produces the same tokens,
  proven against the old pattern on a generated corpus.

## [0.48.0] — 2026-10-26

### Added

- **What Realm shows is masked for who reads it.** A run's file keeps every value as it was
  given, except the error of a project that failed to load, which is masked where it is caught;
  what Realm prints, replies or writes out is masked at the point it leaves. Your terminal
  hides the secrets a deployment manifest declares. Output sent to a file or a pipe (a CI log, for
  one), an agent (every MCP reply, and what `realm agent` sends the model), `realm listen`'s log,
  `realm agent --log-mode`, Slack and the file `realm run export` writes also hide every
  environment value of 8 or more characters and the value after a credential's name
  (`password=…`, `"client_secret": "…"`, `Authorization: Bearer …`), a token after `Bearer ` or
  `Basic `, the text after `token=`, and a URL's password (one holding `/` or a `"` is not read). A
  gate's question hides only the declared secrets, wherever it is shown. Realm's own words — a run's
  phase and the gate-answers value where they stand alone, a completed run's reason, a printed
  command, the `user@host` label that names who took a step — are shown whole. That covers
  `inspect`'s `Cause:`, `abandon`'s `Reason:`, the default reason `abandon_run` writes, `run list`'s
  phase column, `advance`'s last line, `--check`'s value line and the sentence
  `realm agent --run-id` prints for a run that has ended. `abandon`'s own echo now reads the reason
  with the whole line's quote state, as `inspect` does; a line the writer cannot read whole is
  hidden first. A run's phase prints whole on every
  command, also where a variable or a declared value holds the same word. A credential's name is
  also read after a backslash (`C:\app\token: …`), and a value in escaped quotes (`password=\'…\'`)
  is hidden to its closing quote, and so is what is glued to that quote unless it is only closing brackets or quotes before a blank, `&`, `;` or `,` (or the text ends there). A quoted value whose
  closing quote stands on the next line is
  hidden through the line break (a line that a backslash continues before its break counts as the same line); one with no closing quote on its line or the next is hidden to
  its line's end, and the lines after it show. A quote met inside a value written without quotes
  (`password=ab'cd`) ends the value only when a quote of the same kind was left open before the
  name (a `'` between two letters, as in it's, never opens one) and the quote closes — what follows
  it, after any closing brackets or quotes (`}` `]` `)` `"` `'`), is a blank, `&`, `;` or `,`, or
  the text ends there; otherwise it is part of the value, which is hidden whole. The quote that
  closes a quoted value on the line after it opened is read as that closing quote, so a value later
  on that line is read as if no quote were open. A message about the text of your own deployment
  manifest, such as a malformed `${secret:…}` reference, is masked wherever it is printed, so on
  your own terminal it shows as you typed it; its key path now follows Realm's words (`malformed
secret reference '…' at <path>`). See "What the output hides" in `docs/guides/operate-runs.md`.
- **Values withheld when Realm cannot read a run's declared secrets.** When the deployment manifest
  a run's record names cannot be read, or changed or is gone since the run recorded it,
  `realm run inspect`, `realm run attempts` and every MCP reply about the run print each stored
  value as its type and size, and the question as `withheld (declared values could not be read)` or
  `withheld (declared values changed)`. A hash of a value the masking hid, or shaped, is shown as
  its type and size with it (a short value's digest would confirm a guess); where values print
  whole, so do their hashes. When a program that loaded a project creates a run, the run records
  that project's manifest, or that it has none (a creator with no loaded project, or a store that
  does not keep the record, writes nothing), so a run that never ran a step is withheld too.
  `realm run diff` reads each run's declared secrets the same way and takes the same flag. Ids, step
  names, phases and the commands Realm prints still show. `inspect` and `attempts` take
  `--accept-partial-disclosure` to print the values masked with what is known, as `realm run export`
  does; an MCP reply's `disclosure` then says `values: withheld` and `question: withheld`. A run
  whose workflow names no manifest, and a server given no `disclosureProvider`, are not withheld.
  When a run's workflow copy cannot be read, Realm reads the manifest the run's record names.
- **The `disclosure` receipt.** Every MCP reply that is a JSON object ends with `disclosure`: whether
  Realm knew the declared secrets (`resolved`, `partial` or `unknown`, with `declared_cause`),
  whether the environment was checked, and how many values were hidden, by kind. The export file
  carries it, and `realm run inspect` prints it as one `Disclosure:` line after the record.
- **`REALM_NOT_SECRET`, and the manifest key `disclosure.not_secret`.** Each names environment
  variables whose values are not treated as secrets. A manifest's list counts when every manifest a
  program has loaded lists the name; a listed value is still hidden while another, unlisted variable
  holds it. A listed name that is not set draws a warning that names where it is listed. Realm's own
  settings are not treated as secrets. A path under your home folder is hidden in a log, except
  inside a command Realm prints.
  Older realms refuse the manifest key: upgrade every realm that reads the folder first.
- **`realm agent --log-mode`.** Prints as a shared log, as the drives `realm listen` starts do: a
  run's values print as their type and size (`‹string, 42 characters›`), and one `Disclosure:` line
  per run counts what was hidden. The re-attach command does not repeat it.
- **`realm workflow run --params-from-run <run-id>`.** Starts with the parameters of an earlier run
  of the same workflow, read from that run's record as given. It refuses `--params` beside it, and a
  run of another workflow.
- **`realm run export --accept-partial-disclosure`.** Writes the file when Realm does not know all
  of the run's declared secrets, masked with what is known; its last line names the state.
- **A warning when an answer sends a mark back.** Parameters given with `--params`, an answer typed
  at a `realm workflow run` prompt, and an `execute_step` answer that hold a mark Realm prints in
  place of a hidden value (`[REDACTED]`, for one) are recorded as sent, and a warning says the run
  now holds the mark, not the value.
- **`createRealmMcpServer({ disclosureProvider, disclosure })`.** `disclosureProvider(definition, run?)`
  returns the set a reply about that workflow, and that run when the call names one, is masked with
  (the host's declared secrets); without
  one, or when it throws, replies are masked with the environment and say `declared: unknown`;
  when it throws, a reply's values also print as their type and size and its question is withheld.
  `disclosure.notSecret` names environment variables the host shows. Core exports the masking it
  uses: `buildDisclosureSet`, `compileDisclosure`, `disclose`, `discloseGate`, `discloseRecord`,
  `discloseReply`, `environmentEntries`, `notSecretIntersection`, `DISCLOSURE_FLOORS`, `tierFor`,
  `shapeOf`, `markersIn`, `inboundMarkerWarning`, and the types `DisclosureSet`,
  `DisclosureAudience` and `DisclosureReceipt`.

- **`repairActFor(err).command`.** The shell command a repair act names (`rm <path>`, `chmod u+r
<path>`), alone, beside the act's words; the error a run's damaged workflow copy raises carries
  it as `details.repair_command`, and the CLI prints it whole.
- **`check_quotes`: a built-in handler that checks each extracted value's quote against the source
  document (issue #760).** It records, per value, how the quote was found — `exact`,
  `reformatted`, `stitched`, `stitched_out_of_order`, `not_found` or `unquoted` — with offsets into
  the document, and counts them in `by_state` and `all_found`. When a quote is not found, the step
  completes with a warning naming each one by field and nearest offsets; it prints the quote as
  the model gave it, cut at 80 characters, and offsets, never text it read from the document. A
  missing quote never stops the run; a guard on its `all_found`, with `depends_on` on the check,
  does. Registered in `createDefaultRegistry()`.
- **`locateQuote`, the sixth helper `@sensigo/realm` exports for handlers (issue #760).** The rule
  `check_quotes` uses, for a handler of your own. A quote may skip document text only where it
  breaks (at `…` or `...`, a sentence end, `;`, a `:` not between two digits, a double quotation
  mark or a line break), and by the rule only to where the document starts a sentence, a clause or a
  line. A line counts only after a blank line, or a line that ends a
  sentence, a clause or a table row, so text whose lines break inside sentences is read correctly; a
  clause number or a list mark is skipped only at such a line start, and after a full stop the next
  piece must begin with a capital letter or an opening mark (`"` `“` `„` `«` `'` `‘` `(` `[`), or start
  right after one in the document; at a new line that counts, an item after a list mark (`-` `*`
  `•` `◦` `▪` `‣` `·` `–` `—` `|`, or a run of `#`) may open with any word, and a line quoted with its own clause number before a capital
  letter (`2. Send…`) passes. The part before a skip may still end mid-sentence, so a clause can be
  joined to a later sentence and read `stitched`. Whole sentences quoted from far apart read
  `stitched` (`stitched_out_of_order` when reversed). A number written in digits is one unit: a
  digit never matches inside a longer number or next to a letter, and a quote never starts or ends
  on a number's separator or beside a group of thousands. A currency or mathematical sign, or a dash, written right before a
  number belongs to it. A number
  written in words is matched as words. Mathematical signs, primes, ballot boxes and check marks,
  superscripts and fractions are kept, and every dash and hyphen reads as `-` (two hyphens outside
  the Basic Multilingual Plane excepted); a soft hyphen is not a dash: it, like every other
  invisible format character (Unicode's `Cf`) but U+FEFF (which the canonical form reads as a
  space), makes no word edge. A quote's own leading or trailing space never counts as an edge. A
  quote that ends a sentence where the document's goes on is marked `cut_short`, with
  `cut_short_at`; an `exact` quote is marked when its last character is its `.`, `!` or `?` and the
  document goes on, past the closing marks `"` `'` `)` `]` `}` `»` `’` `”`, U+0020 and U+0009, with a
  lowercase letter (`\p{Ll}`) or a digit (`\p{Nd}`) of the Basic Multilingual Plane, and every other
  state at each `.`, `!` or `?` inside the quote, but the dots of `...` and a `.` right after `…`,
  that whitespace (`\s`) or the quote's end follows, unless it ends an abbreviation on the check's
  list or an initial, where the document has no stop and goes on. The handlers reference lists what
  a crafted quote can still get read as found, and what an honest quote is still refused ("What
  `check_quotes` does not catch").
- **`realm run inspect` prints a step's warning on a `Warn:` line (issue #760),** in full, with
  every control character written out. Core exports `controlEscape`, the one spelling of a control
  character a terminal line shows.

- **`error_count`: the total number of problems a refusal found (issue #759).** On the MCP
  reply's `error_details` for `VALIDATION_INPUT_SCHEMA` and `VALIDATION_OUTPUT_SCHEMA`, beside the
  first 10 `errors`; on each record `realm run attempts` reads; and as `last_error_count` in a
  `VALIDATION_EXHAUSTED` reply's `error_details`, beside its `last_ajv_errors`. For programs:
  `ValidationErrorFacts`, the typed facts of the two validation codes; `VALIDATION_PROBLEMS_SHOWN`
  (10); the composer `describeValidationProblems` and its renderings `renderProblemsSentence`,
  `renderProblemsLines` and `renderMore`, with `whitelistValidationRow`; `validationListOf`, which
  reads a refusal's list from a reply; `moreOf`, which reads a failed-attempt record's remainder;
  `storedFileFactsOf`; and `errorCount` on `AgentSubmissionValidation`.

- **How the MCP door handles gate answers is one setting (issue #627).** `--gate-answers` on
  `realm mcp` and `realm serve`, the `REALM_MCP_GATE_ANSWERS` environment variable and
  `createRealmMcpServer`'s `gateAnswers` option take `asked`, `offered` or `withheld`; when more than
  one is set, the most restrictive wins (`withheld`, then `asked`, then `offered`), and a value that
  is not one of the three refuses to start the server (the library throws). `effectiveGateAnswers()`
  (`@sensigo/realm-mcp`) returns the value a server runs with, where it came from and every other
  value set, for an embedder's log. Each bin prints the value on start. An empty flag or option is
  refused; an empty variable stays unset. A form-wait value is refused at start wherever no form is
  sent: under `withheld` or `offered`, on `realm serve`, and with `statelessHttp`. `realm-mcp` reads
  both variables, judges them at start and prints its start line. A start line whose `asked` is set
  by a flag or the variable names that source, and says the default is also asked.
- **Questions go to the person as a form in the chat app (issue #627).** Under `asked`, in a session
  whose client shows forms, the question is sent to the user's app as a form when `start_run`,
  `execute_step` or `advance_run` first reaches it, and the new tool `present_question` sends it
  again (three more times per question in one server process). Realm waits for the answer itself,
  at most `--form-wait-seconds` (`REALM_MCP_FORM_WAIT_SECONDS`, the `formWaitSeconds` option; 30 to
  3600 seconds, 240 by default; the smallest value set wins; refused at start wherever no form is
  sent). Only an accepted form holding one of the question's choices records an answer. The
  reply names an `awaiting` entry where the agent used to get an answer call. The `present` way joins
  the ways; on a library reply it is `unavailable` under every value. The form's text is the gate's
  message, or, for a gate with none, the step's prompt. A question whose deadline only reports its
  expiry (a gate with no `on_expiry`) is still sent as a form, and the form waits the server's form
  wait. When a form ends without an answer, the reply says how: Realm stopped waiting, the person
  closed it, its value was not one of the choices, the app ended it, or the answer could not be
  written.
- **`realm mcp --check` and `realm serve --check` (issue #627).** Each prints the gate-answers value
  it would start with and where it came from, then a separation check of the login that runs it: how
  far that login reaches into Realm's store and the programs Realm runs, each condition measured,
  configured or unknown, and what that means for who can answer a gate. No server is started; a
  bad value exits 1. Condition 2 asks sudo (`-V`, `-n -l` and `-n -ll`), doas (`-C`) and polkit
  (`pkcheck`, with no interaction) in their version, list and check modes, looks users and groups up
  with `getent` and a user's groups with `id -G` (on macOS, `dscl` for a user's shell), and reads
  su's login rules from their files — it never switches user, never asks for a password and never
  opens a login connection; condition 3
  (`root_engine`) checks six engines that run containers or machines as root (Docker, LXD, Incus,
  Podman, libvirt and containerd) and the groups that reach them or the disks; the check says an
  agent cannot record a gate answer only when every way it found needs a credential or is not
  allowed, and lists what no program can see from that login; a rule it does not recognise, a file
  it cannot read, or a tool's error reads "unknown", and the sentence is not printed, unless sudo
  already reads yes, or the unknown is only whether a rule that needs a password runs as the service
  user or root, or with a group that user is in, another rule does, and sudo would ask the same
  password either way (under the default, `rootpw` and `runaspw`; under `targetpw` only when rules
  already run as both, and never for a group after the `:`). A sudo Defaults setting or long-format
  option the check does not read makes sudo's reading unknown, unless sudo already reads yes, with
  sudo's own line, and so does a setting it acts on, listed twice with different values (issue
  #819); the stack `pam_askpass_service` names is read too; sudo's listing is read as sudo prints it
  on each version, and a Defaults setting it cannot split (a value with a space that ends in a
  backslash, or holds a backslash before a quotation mark, prints the same as another setting) reads
  unknown unless sudo already reads yes; under `runaspw`, `runas_default` is looked up by name, as
  sudo looks it up, and another user's password is named; run-as user names match in any case, as
  sudo matches them; a run-as group is compared with the service user's groups as sudo reads them,
  which `id -G` lists — a `%group` in a rule's user list by gid under `match_group_by_gid` and by
  name otherwise, a group after the `:` of its run-as list by name alone, each in any case unless
  `!case_insensitive_group` is listed — and where `id -G` gives no answer that holds the service
  user's primary group, with the service user's primary group and the group `getent` finds (unless
  `!case_insensitive_group` is listed, or `match_group_by_gid` for a `%group`, in any case); when
  `id -G` cannot be read, unless `!case_insensitive_group` is listed, or `match_group_by_gid` for a
  `%group`, a run-as group that does not hold the user by its list or primary group reads unknown,
  since a secondary group named only in another case is not seen, unless sudo would ask the same
  password either way, as above; under `targetpw` a way through a run-as group asks the password of
  the user it runs as — this login's for `sudo -g` alone, and each plain user name's the rule lists
  — and the check names those passwords; a run-as group that does not list the service user is then
  read as not holding it only when the `group` and `initgroups` lines of `/etc/nsswitch.conf`, read
  as glibc reads them, list local sources, and the sentence then adds that the members the system
  lists for each group read are all of its members. su is read toward root as well as toward the
  service user, since root can become that user, so condition 2 lists su toward root, and root's
  condition in the sentence also says its password is not empty. In `@sensigo/realm`, `SWITCH_WHOSE`
  gains `named_user`, and a switch-path reading and clause (a) gain an optional `user`: the password
  of a user other than this login, the service user or root (`runaspw`'s `runas_default` user, or a
  user a `targetpw` group way runs as). Rocky Linux's stock `pam_unix.so try_first_pass nullok` line
  is read, so the stronger sentence prints on a stock Rocky Linux host. A global
  `Defaults !authenticate` reads yes only beside a rule that runs as the service user or root, or
  with a group the service user is in; with none it reads not allowed. A
  `Defaults>user !authenticate` line counts only for a user a rule runs as: a rule that reaches the
  service user only through its run-as groups never counts, since sudo applies no such line to a
  group way. The "Measured for …" line says when no
  store was found, and when the store cannot be opened; condition 7's "no" names the
  two settings files it looked at; the store's time basis is marked "(fact)"; a condition the check
  reads nothing for is "not measured"; the economics line says whether this login can change the
  `realm.yaml` it read, when that file names no `runner.cache.economics`, and a `--project` folder
  that is not there reads unknown (no such folder). The separation check's first line reads
  "Separation: unknown" when the check cannot tell which separation holds; its summary says "is
  unknown" and "was not measured" as the condition lines do; and condition 2 prints "as above" in
  place of how an entry was read when it was read the same way as the entry before it.
- **The `initialize` result names the gate-answers value (issue #627).**
  `capabilities.experimental['realm/gate_answers']` is `{ value, source_kind }`.
- **Each answer records how it arrived (issue #627).** A `gate_response` entry gains `answer`
  (`{ route, shown? }`: `mcp_form`, `mcp`, `cli` or `slack` — `realm agent`'s Slack thread, issue
  #819 — as its door declared it, or
  `{ absent: 'route_not_declared' }`), `driven_by`, `client_prompt_requested` and `principal` (an API
  key's id, `realm serve`'s shared token, or the door's typed absence). `submitHumanResponse` takes
  `route`, `shown`, `principal` and `clientPromptRequested`; an answer's reply `outcome` gains `via`.
  `realm run inspect`'s answer line names the route, the program and the principal. The store test
  kit gains the law `EVIDENCE_KEEPS_ANSWER_FACTS`. `submitHumanResponse` refuses an empty `route`, or
  a `principal` it cannot read (`VALIDATION_OPTION_INVALID`).
- **A load note for author text that names an answer tool (issue #627).** A gated step's
  `instructions`, or the workflow's `protocol.rules`, that names `submit_human_response`,
  `present_question` or `realm run respond` gets the note `AUTHOR_TEXT_NAMES_ANSWER_TOOL`, with its
  line. It is a text match: it finds tool names, not every way of asking.
- **A code for a workflow a later Realm registered (issue #627).** `STATE_NEWER_FORMAT`
  (`report_to_user`, not retryable), with typed facts (`path`, `schema_version`, `reads_up_to`); a
  run's ways name it as the definition absence `newer`. A `schema_version` that is not a number, a
  copy with no string `id`, a copy at the current format whose `steps` is not an object, or a copy
  with no `schema_version` that is not the shape older versions wrote (a string `name` and a number
  `version`) marks the copy as damaged (`RESOURCE_FORMAT_INVALID`), never as one an older Realm
  registered (issue #819 for the last two). A copy an older Realm registered is listed with the
  copies Realm cannot read, as class `legacy`; `realm workflow list` says to re-register each from
  its source.
- **Under `withheld`, the agent is told where a question is, and to pass the run id on (issue
  #819).** The awaiting entry of a reply that carries no `gate` points to
  `get_run_state`'s `pending_gate.resolved_message` when the gate declares a message, and otherwise
  says `get_run_state` carries no question text for this gate and names the step the run waits at,
  as does a reply whose `gate` carries no `display`; every withheld awaiting entry tells the agent to
  give the user the run id, which they may need to answer, and the protocol rules say to present
  `gate.display` when the reply has one. A `respond` way gains `has_message`,
  present when the record keeps the question's text.
- **A host's slip is refused where it called, naming every defect (issue #719).** A new code,
  `VALIDATION_OPTION_INVALID` (`report_to_user`, not retryable): an engine entry (`executeStep`,
  `executeChain`, `executeEngineStep`, `advanceRun`, `submitHumanResponse`, `drainFinalizers`,
  `abandonRun`, `reclaimStep`, `getWorkflowForRun`) handed a part that is missing or of the wrong
  type (the store, the definition, the options or one of them, a `registry` that is not an extension
  registry, a `run` that is not a run record, the `dispatcher` the named step needs), or an options
  member its type does not have, rejects before anything is read or written, naming every defect of
  those parts at once in its message and in `details.invalid` (`{ option, expected, given_type,
fields? }`: type words only, never a value). Core exports `isRunRecordShape`, the one check that a
  value is a run record, and `callsHostDispatcher`, whether Realm calls the host's dispatcher for
  the step `command` names.
- **`JsonFileStore.listWithDiagnostics(workflowId?)` (issue #719).** Every readable run, and each
  run file that cannot be read as a run, with its file, path, class (`empty`, `parse`, `not_a_run`,
  `mismatched`, `legacy`, `unreadable`), reason and way out, with a copy of a run whose own file
  reads listed apart (`copies`); `workflowId` filters the records only, and every damaged file is
  reported whatever the filter. Core exports `UnreadableFileFacts` (a damaged stored file's facts:
  names, classes and type words, never its content) and `unreadableFactsOf`, their one reader;
  `renderUnreadableStoredFile` and `describeStoredFileFault` (the one composer of its message, from
  the facts alone); `unreadableRunFilesError` and `unreadableRunFilesOf`, its reader
  (`{ command, folder, files }`); `damagedFileConcerns`, whether a damaged run file can concern a
  workflow; `isCopyOfReadableRun`, whether it is a copy of a run whose own file reads;
  `displayId`, how a run id a file holds is shown; the length of a run id (`RUN_ID_LENGTH`) and the
  trace files' name parts (`TRACE_BUFFER_FILE_PREFIX`, `SEALED_TRACE_FILE_PREFIX`,
  `TRACE_FILE_SUFFIX`); and the `RunListing`, `UnreadableRunFileEntry`, `UnreadableRunFilesFacts`,
  `StoredFileClass` and `WorkflowCopyParseFault` types. The facts are an error's `details` for now;
  a later version moves them to `facts`.
- **`--prompt-cache` on `realm agent` and `realm listen` (issue #600 PR 2).** It sets what Anthropic
  is asked to cache: `auto`, `short` (Anthropic's 5 minutes), `long` (its 1 hour) or `off`. `auto`,
  the default on both commands, asks for 5 minutes on a drive `realm agent` starts on its own. On a
  drive `realm listen` starts, it asks for 1 hour on the workflow's first trigger, then for
  whichever of off, 5 minutes and 1 hour costs least over the gaps between that workflow's last five
  triggers (a gap counts as read under a lifetime when it is under 90% of it).
  `realm listen --prompt-cache` passes its value on to every agent it starts. Other providers are
  asked for no caching.
  `ProviderCapabilities.promptCache` (`'off'` or `{ lifetime_s }`) says what a provider instance
  asks for on its single-shot request; absent, Realm asks that provider for no caching.
- **The drive says what it asks to cache.** `realm agent` prints one `Caching:` line after
  `Run ID:`: what the drive asks the provider to cache, where the setting came from, for `auto` what
  it chose by, and, when it applies to no step, why. `realm listen` logs `listen: caching` at
  startup with each provider's setting.
- **Every model request records what was asked and what answered.** `UsageRecord` gains ten
  optional fields: `model` (the model the response named), `cache_requested` (`off`, `lifetime` or
  `provider_rules`), `cache_lifetime_s` and `cache_ttl_sent` (the lifetime asked, and whether Realm
  sent it), `cache_requested_source` (`stated` or `runner_default`) and `cache_requested_by` (the
  runner that chose it), `provider`, `endpoint` (`default` or `custom`; the address itself is never
  stored), `cache_split_offered` (whether the provider reports a lifetime split) and `cache_auto`
  (what `auto` chose by: `no_measurement`, `listen_trigger_gaps` with the gaps in seconds, or
  `listen_gaps_unreadable`). `realm run inspect` shows the model and the ask on each cost line, and
  says when a write was kept for another lifetime than the one asked, or when a lifetime was asked
  and nothing was written or read. A record written by 0.47.0 or earlier prints as it did.
- **The composed cost view carries them.** `CostView` gains `models`, `cache_requested`,
  `cache_write_5m` and `cache_write_1h`; `models` and `cache_requested` carry a typed absence by
  cause (`predates_request_facts`, `none_readable`) when no request holds a readable value, which
  `get_run_state` returns and `realm run inspect` does not print. Core exports the type
  `CacheRequestedEntry` (one ask, with what `auto` chose by) and the vocabularies
  `PROMPT_CACHE_SETTINGS`, `CACHE_REQUESTS`, `CACHE_REQUEST_SOURCES`, `CACHE_AUTO_BASES`,
  `REQUEST_ENDPOINTS` and `REQUEST_FACT_ABSENT_CAUSES`; `chooseCacheLifetime`, which lifetime `auto`
  asks for, from the gaps and a provider's own prices and lifetimes (`CacheTiers`), and
  `normalizeCacheAuto`, a `cache_auto` in the shape the record keeps; and `boundRequestFacts`, which
  bounds the free text a request record carries (`model`, `cache_requested`,
  `cache_requested_source`, `cache_requested_by`, `provider`) by the rule every stored name obeys
  and keeps `cache_auto` only in its shape.
- **A store law for the request record.** `@sensigo/realm-testing`'s store fidelity contract gains
  `USAGE_RECORD_ROUNDTRIP`: a store must read back each of the ten fields, in a step's evidence and
  in a failed drive's usage.
- **What the model calls cost, worked out when a run is read (issue #600 caching PR P).**
  `realm run inspect` ends each cost line with what its requests cost in US dollars: the
  `Diagnostics` line, each `attempt i/n` line and the `usage` line under a drive failure. A step with
  more than one attempt adds its total across them to its first line, and the run has a `Cost:`
  line after `Phase:`. `get_run_state` with `include_steps` carries the same figures, unrounded:
  `cost.money`, `cost.endpoints`, the step's `total` and the run's `run_cost`. A figure says where
  its prices came from, whether they are the prices at the call's date or the current price, and
  what caching saved or cost. A `≥` says the figure leaves something out: a request that could not
  be priced, with the reason, an attempt with no usage figures, or a failed drive no longer on the
  record. No money is stored: a run's record and `realm run export` hold none. A run recorded by
  0.47.0 or earlier names no model, so it prints no figure.
- **`runner.cache.economics` in `realm.yaml`: the prices the runner pays.** It names an economics
  file, format v1: `version`, `currency: USD`, and for each model one or more prices, dated from
  the second on, each with its rates per million tokens and optional tiers for a long prompt. A
  model the file does not name is priced from the price list `@pydantic/genai-prices`, when it is
  installed beside Realm; it is an optional peer dependency of `@sensigo/realm-mcp`. Realm ships no
  prices. The `realm-mcp` program reads no `realm.yaml`, so it prices from the list only, and says
  so on every figure. Older realms refuse the `runner` key. See the new page
  `docs/reference/cache-economics.md`.
- **For programs.** Core exports `parseCacheEconomics`, `priceFromEconomics` and
  `CACHE_ECONOMICS_JSON_SCHEMA` (the format), the port `PriceSource` with `priceRequest` (the checks
  around every price: a request whose usage is incomplete, or a price whose model is not the one
  recorded, is not priced) and `NOT_PRICED_CAUSES`, `composeRunCost`, `parseDeploymentManifest`,
  and the types `Money`, `MoneySource`, `MoneySourceTotal`, `RunCost`, `CostEndpoints`,
  `PriceInput`, `PriceResult`, `PricedBy`, `PriceUsage`, `NotPricedCause` and the `CacheEconomics`
  types. `CostView` gains `money` and `endpoints`, and `StepView` gains `total`; `composeCostView`,
  `composeStepViews` and `composeDriveFailureCosts` take an optional price source, and add no money
  without one. `@sensigo/realm-mcp` exports `loadPriceSource`, and `createRealmMcpServer` takes a
  `priceSourceProvider`; `handleGetRunState` called on its own has no default, so every request
  reads `no_price_source`.

- **A program reads what it can do next on a run, and why not (issue #729).** Every reply of the
  engine's functions carries `ways` and `unavailable` (see `EngineReply` below). Core exports
  `composeWaysAt` (the ways of a run record a program holds), `LIBRARY_WORDS` (each way in the words
  of the library function that takes it), `agentActionOf` and `agentRenderedList` (the action word a
  surface derives from them), `cannotGoOnFrom` and `cannotGoOnUntilCorrected` (whether the run can go
  on from here), `raceClausesOf`, and `readSupplier`, which says who supplied an evidence entry's
  answer: an agent step's entry records `supplied_by: "agent"`, and an older entry, or one whose input
  the engine built, says why it names none. A run whose registered copy cannot be read offers the
  repair — the `register` way, with the copy's path — never the answer; the terminal command for it
  is `realm workflow validate --registered <id>`. A trace refused for a step that waits at its own
  question says so, and names that question's answer way.
- **MCP replies carry the reply's facts as data (issue #729).** Beside `next_actions`, a reply now
  has `basis` (what its calls were judged on), `also` (reading the run and ending it, never a next
  step), `elsewhere` (a way only an operator can take, with no instruction), `outcome` (what decided
  a question an answer did not), `races`, `expiry`, and `poll_after_ms` and `until` with
  `agent_action: "await"`. `get_run_state` gains `agent_action` when nothing can be called on an open
  run, and `basis`, `also` and `elsewhere`.

- **A run that cannot go on is named the moment it cannot (issue #729).**
  `realm run list --stuck`, `realm run inspect` and `get_run_state` name a run that cannot go on the
  moment it cannot — the step and the check that refused it — at any age; `realm run inspect` prints
  the way out, and `list --stuck` points at it; the 24-hour idle finding stays as the second
  detector. The finding is `cannot_go_on`;
  `realm run list --stuck` labels it `<step>=cannot_go_on(<check>) (realm run inspect <run-id>)`.

- **Named here, shipped in 0.47.1 (issue #817):** `isAsyncSchemaRefusal` (whether an error is the
  refusal of a schema whose root carries a truthy `$async`) and `asyncSchemaValidity` (that
  refusal's reason, in words), both exported from `@sensigo/realm`; and the exported
  `compileSchema` refuses such a schema with that typed error, since Realm checks data
  synchronously.

### Changed

- **The environment floor is 8 characters, up from 5.** An environment value of 5 to 7 characters
  is no longer hidden from what `realm agent` sends the model. Declare such a secret in the
  deployment manifest to keep it hidden (a declared secret of 4 or more characters is hidden, and
  one shorter is reported when it is loaded). **Upgrading:** a host that keeps its credentials only
  in the environment, with no manifest, should list its ordinary variables in `REALM_NOT_SECRET`
  before upgrading: values of 8 or more characters equal to an environment value are now masked in
  what the agent sees. `PWD`, `OLDPWD` and `_`, which the shell sets to paths, are not treated as
  secrets, and neither are Realm's own settings, such as `REALM_OPERATOR` and
  `REALM_MCP_GATE_ANSWERS`; a value another, unlisted variable also holds is still hidden.
- **The home folder and user name, per surface.** What an agent, a log or a broadcast is shown hides
  the home folder and the user name when they are 8 or more characters long, and every other
  environment value under the home folder, whole; earlier, only the home folder's part of a path was
  replaced. Your terminal and the export file show them.
- **`realm run export` writes version 5, masked.** It refuses, writing nothing, when Realm does not
  know all of the run's declared secrets (the run's manifest changed or is gone, could not be read,
  or the run has no project), unless it is given `--accept-partial-disclosure`. Its output gains a
  third line, `masked: …`.
- **`realm run abandon`'s rerun refers to the run.** It prints
  `realm workflow run <dir> --params-from-run <run-id>`, never the run's parameters.
- **A guard's conditions are in its diagnostics.** A guard step's entry keeps `aborted` and
  `abort_message` in `output_summary`; the conditions it checked move to
  `diagnostics.guard_conditions`. Its `evidence_hash` therefore differs from an entry written by
  0.47.1 or earlier, and `realm run diff` between such runs shows the guard step as changed. A
  later step that reads `<guard>.conditions`, in a `when:` for one, finds nothing there.
- **A value too long to keep is replaced whole.** Where Realm cut a long value at its start and
  added `…[truncated]` (a precondition's `resolved_value`, `skip_details`, a `terminal_reason`, and
  so `realm run inspect` and `get_run_state`), it now writes `‹N characters, not kept›`.
- **The manifest's builder errors write `[REDACTED]`, not `[redacted]`,** and also hide the
  environment's values, the value after a credential's name, a token after `Bearer ` or `Basic `,
  and the text after `token=`.
- **A step's recorded output no longer repeats `_debug`.** The dispatchers of `execute_step`,
  `realm agent` and `realm workflow run` return the input the engine passes them, so `_debug` is kept
  in `debug_output` only.
- **A broadcast prints a run's values as their type and size.** `realm listen`'s log,
  `realm agent --log-mode` and Slack show a value field as `‹string, N characters›` (and `‹number›`,
  `‹array, N items›`, `‹object, N keys›`); errors and hints stay readable, masked. Slack's preview of
  a gate with no message is shown this way.
- **`realm mcp` keeps its stdout for the protocol.** Anything else the process writes to stdout goes
  to stderr, masked.
- **`ValidateVerbatimQuotesHandler`, never registered or exported, is removed (issue #760);** the
  handlers reference points to `check_quotes`.

- **`realm run abandon` at a gate whose workflow cannot be read names the repair (issue #819).** The
  run is still refused, as every run waiting at a gate is; where its answer line would name an
  answer the run cannot take yet, the refusal says the question cannot be answered until its
  workflow can be read, and names the way on: the repair `realm run respond` names for the copy
  (make it readable, or re-register it from its source), the remedy of a copy an older or a later
  Realm registered, or `realm workflow register <file>` when the copy is gone. It no longer names
  `realm workflow validate`, and no longer offers to remove the copy. An empty or blank `--reason` is
  refused, and nothing is recorded. At a gate, a workflow whose copy is gone is reported as not
  registered, whatever its id (a workflow `create_workflow` writes has no gate).
- **BREAKING for assistants that called the engine's steps by name (issue #729).** `execute_step` on
  an `auto` step the engine could run is refused before anything is claimed: `blocked`,
  `Step '<step>' cannot be called now: it is an automatic step: the engine runs it when it is owed.`
  followed by what the engine owes and the call to make, `next_actions` = `advance_run`,
  `agent_action: resolve_precondition`; `advance_run` runs the step with the engine's input. A step
  refused before its claim (its `trust`, a precondition, its `input_schema`) still returns that
  refusal first, judged on the input the engine builds — never the assistant's `params` — and routed
  like every refusal before the claim; a step this server cannot run is refused without a claim or a
  capability block. The library, the CLI and the engine's own chain are unchanged. Such a refusal no
  longer writes a failed-attempt record — the MCP server's `agent_step_attempt_failed` stderr line or
  the run's attempts file: those record an agent step's own refused answers.

- **BREAKING — for programs:** the rules a validation refusal broke moved to the error's typed facts
  (issue #759). For `VALIDATION_INPUT_SCHEMA` and `VALIDATION_OUTPUT_SCHEMA`, a `WorkflowError`'s
  `details.errors` and the core reply's `error_details` are gone; the rows (the first 10),
  `error_count`, `rejections` and `threshold` are on `error.facts` (`ValidationErrorFacts`). The MCP
  reply's `error_details` keeps its keys.

- **`realm run attempts` prints every problem of a refused answer (issue #759).** Each answer's line
  ends with how many problems it had, and every rule it broke, up to 10, follows on its own line,
  then `and N more`, instead of the first rule and `(+N more)`. In a step's trace summary,
  `validation_errors` now counts every violation found; before, the check stopped at the first, so
  it counted one (three for an `anyOf` miss). A run's params refusal, a trace-schema warning and the
  loader's `default_output` error whose problem is an extra property now name its key
  (`/zzextra is not allowed`) where 0.47.0 printed `(root) must NOT have additional properties` (or,
  in the loader, the raw rows).

- **BREAKING — the MCP door's default is `asked` (issue #627).** In a chat app that shows forms the
  agent no longer gets a tool that records a gate answer: the person answers in the app's form. In
  an app without forms the agent keeps `submit_human_response`, marked so the app asks the person to
  approve each call (`_meta["anthropic/requiresUserInteraction"]`), and the answer records that the
  app was asked. A headless client that declares forms but cancels them waits at the question.
  On an HTTP server built per request — `realm serve`, or a program that builds a server per request
  or passes `statelessHttp` — no client gets forms: under `asked` every client keeps the answer
  tool, marked for approval. A program that keeps one server per HTTP session sends forms as stdio
  does.
  **Upgrading:** set `--gate-answers offered` (or `REALM_MCP_GATE_ANSWERS=offered`) to keep today's
  answer tool for every client. A store shared with version 0.47.0: its `realm run advance` prints
  the program that recorded an answer as the run's `Last recorded driver:`, because this version
  stamps `driven_by` on answers and 0.47.0 does not skip them; 0.46.0 is unaffected.
- **BREAKING — the published reply types gain W's members (issue #627).** `DoorPolicy.answers`, the
  `client_prompt` condition on a way's `conditions`, the `present` verb, and the codes
  `no_form_here`, `form_open`, `asks_exhausted` and `door_withholds_answers`.
- **The loader and the registry refuse what this version cannot hold (issue #627).** A step's
  `gate.answer_via` is refused at load, in either form, with or without a time limit; a registered
  workflow whose `schema_version` is above this version's is refused when it is read
  (`STATE_NEWER_FORMAT`).
- **Every MCP tool carries annotations and a title (issue #627).** Reads are `readOnlyHint`; writes
  and the answer tool are `destructiveHint`; `present_question` is neither, with `openWorldHint:
false`.
- **The protocol says what the session's way means (issue #627).** `get_workflow_protocol` always
  adds the rule for an `awaiting` entry, and a line for the session's gate-answers value; its
  confirm rule and the per-step gate text follow the value. They read `gate.agent_hint` when the
  reply has one; under `asked` with forms they say the user's app shows the question as a form.
- **Author text is labelled as the author's (issue #627).** A gate's `agent_hint`, a gated step's
  instructions in the protocol and a workflow's `protocol.rules` are forwarded after "From the
  workflow's author:" (for the rules, "Rules from the workflow's author:"), under every value.
- **`realm run inspect`'s answer line (issue #627).** The answerer reads `(as stated)`; the proof
  part is labelled `token:`, and a token not passed reads "none passed (a token is passed only by
  Realm's MCP answer tool, from the conversation that opened the question, or by a program that
  calls the library with it)". A route a program passes is quoted on one line. The question line
  reads a gate with no message as its step's prompt, from the workflow as registered now, and says
  so; when there is nothing to show, it says why.
- **`realm-mcp` refuses any argument (issue #627).** Version 0.47.0 ignored them. Set
  `REALM_MCP_GATE_ANSWERS` or `REALM_MCP_FORM_WAIT_SECONDS` in the MCP client's `env` block, or run
  `realm mcp` with the flag.
- **BREAKING — a damaged run file of the JSON store has new codes, and its message never quotes the
  file (issue #719).** A run file that is empty, not JSON, JSON but not an object, not a run record,
  or holding another run is `RESOURCE_FORMAT_INVALID` (`stop`); one in the format of an earlier
  Realm is `STATE_LEGACY_FORMAT` (`report_to_user`); one that cannot be read is
  `ENGINE_STORE_FAILED` (`stop`, retryable for `EBUSY` and `EIO`), as is a runs folder that cannot
  be read or made (`resource: 'run_folder'`). Its details are its facts (`resource: 'run_file'`,
  `class`, `path`, and by class `errno`, `shape`, `held_id` and `held_file`, `side_files` or
  `fields`, and `refused` on a keyed create), and its message names the file once, what is wrong
  with it and the way out, with what that does to the run's key and, for a file named by a run id,
  the side files it has, each named; a run id the file holds is shown only when it is a plain id.
  These replace, per surface: `ENGINE_STORE_FAILED` with the parser's text (the library entries; MCP
  `get_run_state`, `execute_step`, `advance_run`, `submit_human_response`), `ENGINE_INTERNAL`
  (`append_trace`, a keyed `start_run`), no code (`abandon_run`), and the parser's raw error
  (`abandonRun`, `reclaimStep`, `drainFinalizers`). The legacy message no longer says to delete
  `~/.realm/runs/`, which freed every key. **Upgrading:** key on the new codes.
- **BREAKING — `JsonFileStore`'s `list()` and `get()` refuse files they used to return (issue
  #719).** `list()` throws the first damaged file's typed error, a copy of a run whose own file
  reads aside: a file that is empty, not JSON, JSON but not an object, not a run record, holding
  another run, in an earlier format, or not readable — where it returned a file that was not a run
  record, held another run or was in an earlier format. `get()` refuses a file that is not a run
  record or holds another run, which it returned. With a `workflowId`, `list(workflowId)` and
  `reconcileKeys(workflowId)` refuse only a damaged file that can concern that workflow: one whose
  content cannot be read, or an object naming no workflow or that one; JSON that is not an object,
  an object naming another workflow, a folder named like a run file, and a copy of a run whose own
  file reads, are skipped. Realm's own commands read through `listWithDiagnostics`. **Upgrading:** a
  caller that must list past a damaged file calls `listWithDiagnostics`.
- **BREAKING — the engine entries check the parts they are handed (issue #719).** `dispatcher` is
  optional in `ExecuteStepOptions` and `ExecuteChainOptions`, and required for a step Realm calls it
  for (an agent step, an `auto` step with neither handler nor service, or a step whose `execution`
  is missing or unknown). A `run` given to `executeEngineStep` or `getWorkflowForRun` must be a run
  record (each of its 14 required fields, with its type; `params` need only be present). Each
  optional member an entry is given is type-checked (`now` a valid `Date`, `registry` an extension
  registry, `dispatcher` a function, the callbacks functions, and so on); an optional member given
  as `null` is refused (leave it out for the default); and an options member the entry's type does
  not have is refused, so 0.46.0's `advanceRun({ dispatcher, input, … })` is refused where it was
  ignored. A missing store is `VALIDATION_OPTION_INVALID` naming `store`, where it was
  `ENGINE_RELEASE_LINE_UNDECLARED`. A defect rejects `VALIDATION_OPTION_INVALID` where a bare
  `TypeError` came before (`now.getTime is not a function`, `Cannot read properties of undefined`),
  or where the call ran. `StepDispatcher` may return the step's output as a plain value.
  **Upgrading:** pass each part with its type, and no option the entry does not take.
- **BREAKING — `parseFailureError(path, fault)` (issue #719).** It takes the copy's file and the
  fault, stated: `{ kind: 'not_json' }`, or `{ kind: 'not_object', shape }` for JSON that is not an
  object. It no longer takes the workflow id (the copy is named by its file) or the parser's error,
  and its message no longer quotes it (`the registered copy of '<id>' is not JSON`). The registrar's
  `RESOURCE_FORMAT_INVALID` details gain `resource: 'workflow_copy'` and `class` (`empty`, or
  `parse` with `shape`); a copy holding only blanks is `empty`, as a run file is.
  **Upgrading:** pass the path and the fault.
- **BREAKING — Realm now asks Anthropic to cache each step's fixed instructions (issue #600
  PR 2).** A drive `realm agent` starts on its own asks for 5 minutes; a drive `realm listen` starts
  asks for 1 hour on its workflow's first trigger, then for off, 5 minutes or 1 hour by the gaps
  between that workflow's recent triggers (`--prompt-cache auto`, above). What is cached is the
  fixed part of a single-shot agent step's request: the step's profile, Realm's instructions and its
  schema. The step's prompt is not cached, and nothing is cached on a
  step that calls tools. Anthropic charges more than ordinary input for a cache write and much less
  for a cache read, and a 1-hour write costs more than a 5-minute one
  ([Anthropic's prompt-caching pricing](https://platform.claude.com/docs/en/build-with-claude/prompt-caching#pricing);
  prices differ by model). So caching costs more for a step that runs less often than its lifetime:
  each call writes and none reads; under `realm listen`, `auto` turns caching off for a workflow
  whose triggers are that far apart. A repair pass within the lifetime reads what its step wrote,
  unless the step's submit tool changed between them (the strict-output fallback) or the cached part
  is shorter than the model's minimum. Realm asks OpenAI for no caching: OpenAI's own automatic
  caching is unchanged, and `--prompt-cache off` does not turn it off. **Upgrading:** a gateway
  behind `ANTHROPIC_BASE_URL` that rejects `cache_control` makes runs fail; run with
  `--prompt-cache off`.
- **`--prompt-cache` is refused where it can change nothing.** `realm agent --prompt-cache` is
  refused, before any run is created or changed, for a provider Realm asks for no caching and for a
  workflow with no agent step it could apply to (an agent step without tools). `realm listen` given
  both `--provider openai` and `--prompt-cache` is refused at startup. `--provider-module` cannot be
  combined with `--prompt-cache`.
- The total across a step's attempts, which the 0.46.0 notes called issue #600 PR 2's job, moves to
  the later change that prices model calls. That change is issue #600 caching PR P, above: the total
  is the step's money across its attempts.
- **`realm run inspect` shows the request's `provider` and `endpoint` (issue #600 caching PR P).**
  They appear inside the money figure: `priced as anthropic's claude-sonnet-5-5`, and
  `list price, your endpoint may bill differently` on a figure from the price list for a request
  that went to an endpoint other than the provider's own. When a lifetime was asked and nothing was
  written or read, the clause that says so adds `, or the endpoint dropped the request to cache` for
  such a request only.
- **BREAKING — the engine's reply is `EngineReply`, and what can be done next is data (issue #729).**
  `ResponseEnvelope` is renamed `EngineReply`. It no longer carries `next_actions`, `agent_action`,
  `blocked_reason.suggestion` or the sentence that named the next call. It carries `ways` (what can
  be done next: `respond`, `run_step`, `advance`, `inspect`, `abandon` and `register`, each with what
  it needs), `unavailable` (what cannot be done now, each with a code, its facts and the ways that
  lead on, `remedy`) and `basis` (the record and the moment they were judged on). An error reply
  carries `intrinsic_action` (the error's own action word) and `error.remedy`. Each surface words
  the ways: the MCP tools' replies keep `next_actions`, `agent_action` and
  `blocked_reason.suggestion`, made from them; the CLI prints the commands; a program reads them.
- **BREAKING — `agent_action` gains `await`, and `wait_for_human` is renamed `wait_for_service`
  (issue #729).** `await`: nothing can be called now because another process holds the step; the
  MCP reply then carries `poll_after_ms`. An adapter's reply when its service fails says
  `wait_for_service`. An `ok` reply on a run that has not ended and offers nothing to call now says
  `report_to_user`, or `await`.
- **BREAKING — the claim token rides the answer, not the gate (issue #729).** `gate.claim_token` is
  removed. The reply that opened a question carries the token in its `respond` way's `proof`; the
  MCP reply carries it in the answer's `claim_token` parameter, as before.
- **BREAKING — a late answer's expiry moves to a receipt (issue #729).** A late answer's expiry is the reply's `expiry` receipt (`ExpiryReceipt`: `gate_id`, `step`, `on_expiry`, `choice`, `enacted_via`, `by_this_call`, `expired_at`, `overdue`); `error_details` no longer carries `expired_at` or `overdue_ms`.
- **BREAKING — core no longer exports the next-step composers (issue #729).** `answerAction`,
  `answerOf`, `buildNextActions`, `cannotGoOnLines`, `cannotRunClause`, `cannotRunWayOut`,
  `cannotRunWayOutApplies`, `cannotRunWayOutTools`, `cannotRunWords`, `capabilityMarkerWayOut`,
  `describeNext`, `notCallableReason`, `owedCallWords`, `owedRunsClause`, `respondCommand` and
  `waitingWords` are removed. A program reads the reply's `ways` and `unavailable`; `LIBRARY_WORDS`
  says each way in the library's own functions.
- **BREAKING — `@sensigo/realm-testing`'s `createGateResponder` returns `EngineReply` (issue #729).**
- **The CLI says what is so, and keeps commands apart from sentences (issue #729).** A run whose
  workflow is not registered is refused with `Workflow '<id>' is not registered in this workflow
store, …`, never "most often". `realm agent --run-id` on a run that has ended says `Run <id> has
already ended (<phase>)`, who ended it when the record says, and the recorded reason on its own line
  (`Reason: "…"`). A drive that stops with nothing ready prints each reason on its own line, then
  `To read it:` and `To end it:` with their commands. A printed command is quoted or on its own line,
  never followed by a full stop. For a step refused for its input that builds no input from an
  `input_map`, the lines about a run that cannot go on add that an operator supplies its input, and
  that no `realm` command does. The attending timer's line about an expired question is the same line
  every surface prints.
- **Agent routing (issue #729).** An answer whose gate ID is not the open one says
  `agent_action: "report_to_user"` (it said `resolve_precondition` when something could be called).
  An `auto` step that builds its input with `input_map`, refused for it when called by name, says
  `resolve_precondition` when another step can be called. The protocol's standard rules are six: the
  first says what to do when `next_actions` is empty, the sixth what `also` and `elsewhere` are.

- `realm run list --stuck`'s not-inspected warning now says the copy's run was also not checked for
  whether it can go on (issue #729).

### Fixed

- **`realm run diff` no longer marks a step `=` when the two runs failed with different messages, or when its question was answered differently, or settled or ended by its expiry in one run only.** The status column's `skipped` is documented.
- **`realm run diff` no longer marks a step `≠` when two outputs hold the same fields and values in another order.** It compares the outputs themselves, so runs recorded before and after this change compare correctly. The hash is unchanged: it is of the output as recorded, field order included (issue #840 would change that).
- **Three docs statements about processors are corrected (issue #642).** The core README no
  longer lists `normalizeText` and `computeHash` among its exports; the testing README says
  `testProcessor` calls a processor's `process` on a `{ text, metadata }` input; the testing
  reference no longer says processors run in fixture runs.

- **The capability block's `context_hint` no longer says `then follow next_actions` beside an empty
  list (issue #729).** The MCP reply ends with the step's own words (`'<step>' cannot run here
(capability): …`).

- **A refused answer names every problem, not only the first (issue #759).** The schema check
  stopped at the first rule an answer broke, so an agent learned one problem per refusal and its
  step could run out of tries before the answer was right. A refused step answer, a refused
  `start_run`'s params and an input an `input_map` builds now name every problem, up to 10, with the
  total; `realm agent`'s repair message, `realm run attempts` and the trace-schema warning carry the
  same list in the same order, with `and N more` when there are more. The exported `compileSchema` builds its validators the same way: each collects every error of a check, not only the first.

- **A dispatcher's call no longer leaves its step's timer running (issue #719).** A dispatcher that
  threw synchronously, or was not a function, left a `STEP_TIMEOUT` timer that rejected unhandled up
  to an hour later and could end the host's process; one that returned a plain value failed with
  `.then is not a function`. Now no timer outlives the reply, and a plain value is the step's
  output.
- **One damaged run file no longer takes a command down (issue #719).** `realm run list` lists the
  readable runs and names each damaged file on standard error with its way out, exit 0, where it
  failed, or crashed on a file that was JSON but not a run. `cleanup`, `purge --older-than`,
  `reclaim --all`, `drain --all` and `migrate --stamp-seals` act on the readable runs and name the
  rest; `drain --all` no longer crashes, and `migrate --stamp-seals` lists such a file in its own
  group and counts it apart from the terminal runs in its residue line. Under a filter that no
  readable run matches, `realm run list` says `No readable runs found for <the filter>.`.
  `realm listen`'s expiry sweeper sweeps the readable runs and logs a damaged file once, with its
  way out (again only when the file or its way out changes), where every pass failed on a file that
  was empty, not JSON or not readable. `reconcile` and `gc --heal` refuse with one error naming
  every damaged file and the command to run again, flags included, where they failed on a file
  that was not JSON with the parser's message, naming no file, and on a file they could not read
  with the system's error, which named the file. A copy of a run whose own file reads is not a
  damaged file: `realm run list` names it with its way out and does not count it, and the other
  commands that read every run (`cleanup`, `purge --older-than`, `reclaim --all`, `drain --all`,
  `migrate`, `reconcile`, `gc --heal`, the sweeper) pass over it; a read by its own name still
  refuses it.
- **A keyed run creation is stopped only by a run file that can affect it (issue #719).** The
  fallback scan reads each file through the one reader and the one scope rule. A file whose content
  cannot be read (not readable, empty, not JSON) still refuses every new key, now with a message
  naming it, its way out, and that every new key is refused; a file that is JSON but not an object,
  or an object naming another workflow, does not stop it (0.47.0 created past them; a `null` file
  threw), nor does a folder named like a run file; a readable object of this workflow (or naming
  none) that is not a run record, holds another run, or is in an earlier format refuses only the key
  it carries; and a copy of a run whose own file reads lets that run answer its key, as in 0.47.0.
- **No message quotes a stored file's text (issue #719).** The parser's message, which quotes the
  file around the fault (a param, a token), no longer reaches a run file's error, the registrar's
  parse error, or the warning for a corrupt idempotency-key pointer.
- **`realm agent`'s `drive-failure record LOST` line says why when the store refused with a Realm
  error (issue #719)**, such as a run file that cannot be read, with its way out — once, when the
  failure being recorded is that same refusal.
- **The attending-process expiry timer no longer says another enactment point "will still catch"
  a gate whose run file cannot be read (issue #719)**: every enactment point reads that file, and
  the warning says none can read the run until its file is repaired (or, for a read error, can be
  read) or is moved out. A read error that may pass (`EBUSY`, `EIO`) keeps "another enactment point
  … will still catch it".
- **`realm run reconcile`'s exit code is documented as it is (issue #719):** 1 on a failure; the
  page said 0.
- **`realm run inspect` escapes a cache basis or state word it does not recognise (issue #600
  caching PR P).** A stored word holding a control character was printed to the terminal as it was;
  it is now escaped (`unrecognized state "x\u001by"`).
- **Docs:** `@sensigo/realm-testing`'s law table says `EVIDENCE_KEEPS_DRIVER_AND_PROOF` checks the
  evidence entry's `output_source`, and the cli README lists `--strict-base-url` among the flags
  `--provider-module` cannot be combined with.

- **Schema checks no longer recompile their schema on every call (issue #560).** The run-time
  checks (input, output, params and trace) compile each authored schema whose content is plain JSON
  once per process and reuse it; the check at a workflow's load still compiles, so its strict-mode
  notes are captured on every load, and the run time then reuses that compile. The cache holds at
  most 256 schemas, weighed by their text, their values and the compiled code they keep, up to
  about 30 MB at its bound in the heaviest case measured; a schema heavier than the whole bound is
  compiled each time and not kept; a kept schema keeps no error rows between checks. A schema
  holding a date, an infinite number or binary data is compiled each time, as before. A schema with a `$ref` whose target Ajv compiles as a function of another schema (such as the JSON-Schema meta-schema) is compiled fresh on every call, as before. On one machine, in one session with
  the two builds run in turn, `realm run list --stuck` over 50 stuck runs took 2.2–2.8 s before
  this change and 0.6–0.7 s after. The exported `compileSchema` is unchanged: it compiles a fresh
  validator on every call.

- **`check_quotes` no longer reads a different word as found when a mark on a letter differs (a vowel sign, a tone mark, a stress mark), and no longer misplaces a quote after a character outside the Basic Multilingual Plane (#845).** A quote that differs from its source by a vowel sign or tone mark (Hindi, Thai and other scripts
  that write vowels as marks; an Arabic or Hebrew vowel mark the quote leaves out is optional) no
  longer reads as found; a character outside the Basic Multilingual Plane (for example a CJK
  Extension-B letter) no longer shifts a found quote's position or makes an honest quote read not
  found; a word cut from inside another word, after a combining mark, no longer reads found.

### Security

- **`@sensigo/realm-cli`, `@sensigo/realm-mcp` and `@sensigo/realm` `< 0.48.0`** — one advisory,
  [GHSA-4928-fv4v-hjq9](https://github.com/sensigo-hq/realm/security/advisories/GHSA-4928-fv4v-hjq9).
  Upgrade to 0.48.0; the advisory gives the details.

- **`zod` 3.25.76 → 4.6.7 in `@sensigo/realm-mcp` — BREAKING for MCP clients.** HIGH
  [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) / CVE-2023-54404: zod
  before 4.6.6 checks every element of an array before it reports, so one `tools/call` holding a
  long array of wrong values could make the MCP server hold hundreds of megabytes. zod 4.6.6 refuses
  a list over its size bound before checking its items, so every list in a tool's parameters now
  has one, and the whole call has a bound no parameter can forget:
  - one call's arguments hold at most 50,000 array elements and object members, counted together;
    a larger call is refused before any parameter is checked, with `Invalid arguments for tool
start_run: arguments contain more than the maximum of 50000 elements`;
  - `create_workflow` takes at most 200 steps, each with one `depends_on` — the step just before
    it; `start_run_batch` at most 1,000 items; `append_trace` and `execute_step` at most 200 trace
    entries in one call. A longer list is refused with `Too big: expected array to have <=200 items at steps`. An
    `execute_step` trace of more than 200 entries was accepted and cut to 100; it is now refused.
  - The refusal texts are zod 4's, and name the expected type: `Required` → `Invalid input:
expected string, received undefined`; `Expected string, received number` → `Invalid input:
expected string, received number`; `Invalid enum value. Expected 'a' | 'b', received 'c'` →
    `Invalid option: expected one of "a"|"b"`; `Invalid literal value, expected "strict"` →
    `Invalid input: expected "strict"`; `Array must contain at least 1 element(s)` → `Too small:
expected array to have >=1 items`; `Expected object, received string` (a record) → `Invalid
input: expected record, received string`; `Number must be greater than 0` → `Too small: expected
number to be >0`; `Expected integer, received float` → `Invalid input: expected int, received
number`. A trace entry's `data` value of another kind reads `expected a string, a number, a boolean
or null`. No text shows the value it refused.
  - One wrong parameter is refused with zod's line; two or more with one summary, under 4,000
    characters, so a client that cuts a long text keeps the count: the count on its first line
    (`2 problems in 2 places`), then up to 10 places, each a path and what it expected
    (`run_id: expected string`; many problems in one record as
    `trace[0].data: 10000 problems — expected a string, a number, a boolean or null (first: k0, k1, k2)`),
    then `and N more places (T in all)`. A list over its bound, or a `max_items` that is not a whole
    number, prints zod's lines.
  - `Infinity` is now refused on `llm_timeout_seconds`, on a trace entry's `data` values and inside
    `params` and `input_schema` (it was already refused on `max_items`; zod 3 accepted it in the
    free-form records and stored `null`); a JavaScript client sends such a value as `null`, so this
    reaches only raw-text callers; an integer beyond 2^53−1 is refused on `max_items` and warned
    about inside the free-form records. In the non-finite refusal and in the warnings, the first ten
    are named, then the count; `start_run_batch` counts each item's warnings on their own.
  - In `warnings`, a reply's list of unknown keys, of steps that need a handler or adapter the
    runner lacks, of inbound markers, or of numbers JSON cannot carry names the first ten, then the
    count: `create_workflow`'s, `advance_run`'s and `submit_human_response`'s unknown keys
    (`and 1 more unknown key was ignored (11 in all)`; a near miss of `claim_token` is named first),
    `start_run`'s and `start_run_batch`'s steps that need a handler or adapter the runner lacks, and
    `execute_step`'s inbound markers. `create_workflow`'s `diagnostics` keeps the first ten entries
    (the count is in `warnings`). The CLI's inbound-marker warning (`realm run`, `realm agent`)
    names the first ten markers too.
  - `create_workflow` refuses a `depends_on` that is not the step just before (it used to accept and
    silently re-wire it) and more than one name.
  - `tools/list` no longer says `additionalProperties: false` on any tool, and the three tools that
    keep unknown keys advertise `additionalProperties: {}` (was `true`); each list advertises its
    bound (`maxItems`), and each record `propertyNames`. What the server accepts of unknown keys is
    unchanged.
  - The types of `./dist/tools/*` (`traceEntrySchema`) are zod 4's. Closes #324. The temporary
    accepted risk for this advisory is retired from both `audit-ci` files.
- **`@modelcontextprotocol/sdk` 1.31.0 → 1.32.0** — two advisories. HIGH
  [GHSA-22jm-h49p-29qw](https://github.com/advisories/GHSA-22jm-h49p-29qw) / CVE-2026-111767 (CVSS
  8.6): the SDK's experimental in-memory task store did not tie a task to the session that created
  it. MODERATE [GHSA-6prh-2h8m-c8cw](https://github.com/advisories/GHSA-6prh-2h8m-c8cw) /
  CVE-2026-111769 (CVSS 6.5): the SDK's HTTP client transports and OAuth requests followed a
  redirect to any origin, re-sending custom headers and, on a 307 or 308, the body; they now follow
  one only within the same origin. Realm pins the SDK exactly, so `@sensigo/realm-cli` and
  `@sensigo/realm-mcp` now depend on exactly `1.32.0`. Exposure: none. Realm's MCP server creates
  no task store and declares no tasks capability, and no SDK module realm imports loads the store
  (`experimental/tasks/stores/in-memory.js`); realm's client side uses the stdio transport only and
  loads neither the HTTP client transports nor the OAuth client. Visible in realm: a `tools/call`
  that omits its arguments is now checked as if it sent `{}`, so every tool that takes parameters
  still refuses it, and the refusal names each missing parameter (`Invalid input: expected string,
received undefined at run_id`).
- **`body-parser` 2.3.0 → 2.4.0** (lockfile only; `content-type` 2.1.0, `iconv-lite` 0.7.3 and `qs`
  6.16.1 move with it) — HIGH
  [GHSA-27r3-jxmh-p828](https://github.com/advisories/GHSA-27r3-jxmh-p828) / CVE-2026-111181 (CVSS
  7.5): a compressed request body followed by trailing bytes could deny service. It reaches realm only
  through the MCP SDK's Express helpers. Exposure: none. None of the SDK modules realm imports loads
  Express, `body-parser`, `raw-body`, `qs` or `iconv-lite`.

---

## [0.47.1] — 2026-10-17

One security fix; nothing else changes.

### Security

- **`@sensigo/realm-cli`, `@sensigo/realm-mcp` and `@sensigo/realm` `<= 0.47.0`** — one advisory,
  [GHSA-77ch-g3v5-8wxx](https://github.com/sensigo-hq/realm/security/advisories/GHSA-77ch-g3v5-8wxx).
  Upgrade to 0.47.1; the advisory gives the details.

---

## [0.47.0] — 2026-10-14

Ten BREAKING changes; Realm is pre-1.0, so they ship in a minor, and each says how to upgrade
(**Upgrading**). New is the owed call: one view of what a run owes the engine, and one call that
runs it (`advance_run` over MCP, `realm run advance` from a shell), named by every surface that
says what comes next. An `auto` step that uses its `input_map` has its `input_schema` checked
against the input the map builds. `realm listen` now delivers its early replies (`413`, `408`) and
bounds what it reads after them. The release also carries security updates (see Security).

### Added

- **The owed call (issue #625, PR-2a).** When engine work — a guard, an `auto` step — can run and
  nobody is running it, every read surface and every reply whose writer loads the definition names
  ONE call that runs it.
  - `next_actions` ends with the act `advance_run {run_id}`, always last, so `next_actions[0]` stays
    the agent step.
  - A new MCP tool **`advance_run`** runs it in the receiving server's environment; its reply
    carries `continued_by`, the program that ran the steps, and empty `data` and `evidence`, as
    `execute_step`'s does.
  - A new CLI command **`realm run advance <run-id>`** runs it from a shell with no model provider
    and no key.
  - Before it runs, it prints what it will run, the folder the steps' project code is loaded from —
    the workflow's own project, whatever folder the shell is in (for a workflow made without one,
    `--project` or the shell's folder) — and that the environment is the shell's; how this program's
    project code compares with the run's last record; and the run's last recorded driver.
    `realm run respond`'s line for owed work says what the `realm run advance` it names runs, the
    folder its project code is loaded from, and that its environment is its shell's.
  - When an open question's time is up and it declares `on_expiry`, carrying out that default or
    abort is owed engine work too: `advance_run`, `realm run advance` and `advanceRun` carry it out
    first, with the disclosure line in the reply's `warnings`, then run what it made owed.
    `get_run_state` says `advance_owed` and offers `advance_run` for it (`workflow_unresolved` on a
    server that cannot read the run's workflow, as `gates.md` says; 0.46.0 said `awaiting_human` for
    every open question). `describePending` and
    `buildNextActions` take the clock `now` for it, as a required argument (the view's
    `expiry_due`; see the BREAKING entry under Changed); core exports
    `dueExpiry`, `dueExpiryWords` and the type `DueExpiry`. A question not yet expired, or with no
    `on_expiry`, is never touched.
  - `realm run respond` prints, when its answer leaves an agent step ready, the line `realm run
advance` prints for it, with the command that drives it.
  - Core exports the view: `describePending`, `checkPreClaim`, `engineStepInput`,
    `PRE_CLAIM_REFUSALS`, `ADVANCE_OWED`, `composeNextActionsStatusWord`, `describeNext`,
    `owedList`/`owedNames`/`owedWords`, `cannotRunWords`/`cannotRunClause`,
    `cannotRunWayOut`/`cannotRunWayOutTools`/`cannotRunWayOutApplies`, `withFullStop`,
    `CAPABILITY_BASES` and the type `CapabilityBasis`.
  - Core also exports `cannotGoOnHere`, `cannotGoOnLines` and `capabilityMarkerWayOut`: when a run
    cannot go on from here, the lines an operator surface prints — each step that cannot run, then
    the way out.
  - Core also exports `stepsThatCannotRun`, every step that cannot run, agent and `auto`, in the
    order of the workflow, and `AGENT_PRE_CLAIM_REFUSALS` with the type `AgentPreClaimRefusal`: the
    checks an agent step is judged by before its claim (trust, precondition — never its input
    schema, whose input is the agent's answer). `checkPreClaim` takes `members` to run only some of
    its checks. The view carries `agent_refused` and `cannot_run`.
  - Core also exports `judgeProgramFit`/`PROGRAM_FITS`, `describeRunDriver` and `bareStepOutput`.
  - Core also exports `executeEngineStep`, the one way the engine runs an `auto` step it owns, with
    its own input. It runs no other kind of step: named an agent step, a guard or a finalizer, it
    throws a `WorkflowError` (`ENGINE_INTERNAL`) that names the step and its kind, and writes
    nothing.
  - Core also exports `guardEndingOfRun`, the guard that ended a run, read off the record.
  - `describeRunDriver(run, definition)` counts only newer entries that could have named a driver:
    step executions and cleanup steps, never an answer or a guard's entry.
  - `get_run_state` gains `pending_guards` and `engine_runnable`.
  - `engine_runnable` judges each eligible `auto` step for the server's registry, with `refused_by`
    and `refusal` when it cannot run here.
  - `get_run_state` also gains `agent_refused`: each agent step that is ready to start but refused
    before its claim, for a failed precondition or an invalid `trust`, in the order of the workflow,
    as `step`, `runnable_here: false`, `refused_by` and `refusal`. Such a step is never offered in
    `next_actions`, and every reply that says what comes next names it with
    `'<step>' cannot run (<check>): <why>.` instead of `Ready for the agent`.
  - For a missing handler or adapter, an `engine_runnable` entry also carries `basis`: `registry`
    when the server's own extensions lack it, `marker` when a caller that passes no extensions
    judged it from the run's record.
  - A `marker` refusal is said in the past tense, `could not run (capability)`.
  - An input refusal names the field and what it must be, or the property the schema does not allow
    (`'<property>' is not allowed`).
  - `executeStep`'s own message is unchanged.
  - A run `start_run` creates on which nothing ran says what comes next in its `context_hint`: the
    agent steps ready, the owed work, each step that cannot run.
  - `realm run advance` opens `Nothing is owed to the engine:` only when nothing is owed.
  - It opens `The engine can run nothing now:` when owed steps cannot run or are in flight
    elsewhere.
  - It and `realm agent`'s stop line give one way out when every step refused before its claim is
    refused for its `trust` or a precondition: correct the workflow, register it again, then
    `realm run advance`, or abandon. A step refused for its input schema gets its own way first.
  - Under the same condition, every reply that says what comes next ends with the same way out in
    the tools' words:
    `Correct the workflow and register it again, then call advance_run; or end the run with abandon_run.`
  - Those replies are a step's reply, an answer's reply, `start_run`'s creation reply, and
    `advance_run`'s reply that ran nothing.
  - Each `started` entry of `start_run_batch` carries `context_hint`: the sentence `start_run`'s
    reply carries for a run on which nothing ran (one composer), with the way out when the run
    cannot go on.
  - `realm run respond`, when its answer leaves nothing that can run from here, names each step
    that cannot run, then the way out.
  - `realm run inspect` prints the same way out after its `Cannot run` lines when the run cannot go
    on until its workflow is corrected.
  - `realm run drain` (on a live run, and after `--expired --force`), `realm run resume` and
    `realm workflow run` print the same lines when the run cannot go on from here; `realm listen`'s
    sweeper logs them as `cannot_go_on`.
  - `realm run resume` prints those lines in place of its `Drive it with:` lines when the resumed
    run cannot go on from here (driving it would only stop on that step).
  - `execute_step` called by name on a step refused before its claim for a failed precondition or
    an invalid `trust` — an `auto` step or an agent step — ends its `context_hint` with the way out
    (`Correct the workflow and register it again, then call advance_run; or end the run with
abandon_run.`) when nothing else can run; an input-schema refusal of the caller's own input is
    unchanged (for a step that uses its `input_map`, see issue #688 under Fixed).
  - `advance_run`'s reply names the step that stopped the call in `stopped_step`, as
    `execute_step` and `start_run` do.
  - When no step is refused before its claim, the last of those lines is
    `To end the run instead: realm run abandon <id>` (a step this program lacks the handler or
    adapter for names its own way out).
  - A step refused for a missing handler or adapter, judged with the caller's own extensions, ends
    with its way out (`— load the missing extension, or run the step on a runner that has it`).
  - `realm run inspect`'s past-tense line ends
    `— from a program that has it: realm run advance <id>`.
  - An invalid `trust` is named in the view in the run-health finding's words
    (`the engine will refuse this step at dispatch (VALIDATION_TRUST_VALUE)`).
  - `executeStep`'s refusal keeps its dispatch words.
  - `classifyRunHealth` takes an optional `registry`.
  - `get_run_state` passes its own, so a server that can run a step reports no `capability_block`
    finding for it.
  - `inspect` and `--stuck` read the record alone.
  - A bare `auto` step's evidence gains `output_source` (`driven_step` · `dependency` · `run_params`
    · `none`), one exported vocabulary, `OUTPUT_SOURCES`. Core's `outputSourceOf(entry, definition)`
    gives, for any evidence entry, the source or why there is none (`not_an_output_entry`,
    `definition_unavailable`, `not_a_bare_step`, `predates_output_source`; also exported:
    `OUTPUT_SOURCE_ABSENT_CAUSES`, `isBareAutoStep`). `realm run inspect` prints `Output source: …`
    under a bare step's `Output:`; `get_run_state` and `realm run export` show nothing new, each page
    saying why. The store TCK's `EVIDENCE_KEEPS_DRIVER_AND_PROOF` law now also requires a store to
    round-trip `output_source`.
  - Two reply codes are added. `executeStep`'s reply when another process holds the step it was
    about to claim carries `error_code: 'STATE_STEP_ALREADY_CLAIMED'`; it had none.
  - `get_run_state`'s release-line refusal carries `error_code` and `error_details`.

- **The precondition refusal prints the value it read safely (issue #625, PR-2a).** The precondition
  refusal that `realm run inspect`, `realm run advance`, `realm agent`, the replies' hints,
  `get_run_state` and the `realm listen` log print names the value it read as JSON on one line, its
  control characters escaped (`Resolved value: "bad\nPhase: completed"`), so a value from a step's
  output cannot start a line of its own or write a terminal escape there. `execute_step`'s
  `blocked_reason.suggestion` is unchanged.

### Changed

- **BREAKING — an `auto` step with a handler or a service and an `input_map` has its `input_schema`
  checked against the input the map builds, not the caller's input (issue #688).** That is the input
  the step receives. Caller input (MCP `execute_step`, `realm workflow run`'s typed answer) is no
  longer what such a step's schema checks, and a schema written to fit the raw input — the
  workaround given on #688 on 2026-10-05 — is now refused. **Upgrading:** rewrite the schema for
  the input the map builds; `realm workflow test` follows the same rule. Core exports
  `consumesInputMap`, `refusedInputField` and `newRunCanChangeInput`, and the type `InputMapStep`
  (each step's `execution`, `handler`, `uses_service`, `input_map`, `input_schema` and
  `depends_on`).

- **`realm workflow run`'s gate prompt closes when something else settles its question (issue #625,
  PR-2a).** While the prompt waits, this process's own expiry timer, or another process (`realm run
respond` in another terminal, `realm run advance`, `realm run drain --expired`, `realm listen`),
  may settle the question. The prompt then closes and prints what the record holds, as `realm run
inspect` prints it: `This prompt is closed: the question on '<step>' is no longer open — Answer:
<choice> · …` (or `— no answer was recorded; the run is '<phase>'.`), and the run goes on. It no
  longer waits for an answer that can no longer be recorded (pressing Enter printed `your choice ''
was not recorded`). The prompt reads the record twice a second while it waits.
- **`realm workflow run`'s step prompt closes when another process runs the step; its gate prompt
  shows the question (issue #625, PR-2a).** While the prompt for an `auto` step waits, another
  process may take or run that step (`realm run advance`, `realm agent`, an MCP `execute_step`). The prompt
  then closes and says so — `This prompt is closed: step '<step>' was taken by <program>, and
completed; not run here.` — where it kept the prompt open and printed `✓ → completed | hash: n/a… |
n/a` for the other process's work; an answer that reaches the engine after the run ended prints
  `Not run here: <why>`. While the other process still holds the step and nothing else is ready,
  the prompt waits for it, as `realm agent` does, and runs what is ready once the record changes;
  after 60 seconds with no change it names the step and `realm run reclaim`, and hands the run back
  at that step, never calling it stalled: `Stopped waiting — detached from run '<run>' at step
'<step>' (phase: running). The run is saved.`, then `realm run advance <run>`, to run once the step
  is no longer in flight, and `realm run inspect <run>`; exit 1 (it printed `No eligible steps in
phase 'running'. Workflow stalled.` and exited 1 at once). The
  gate prompt prints the question before its choices — the gate's `message`, or the step's `prompt`
  when the gate has none, as the reply that opened the gate renders it — each line as written:
  `Question: <text>`, or `Question:` with the lines indented below it, any other control character
  written as `realm run inspect` writes it in its `Message:` line (a tab as `\t`); it printed only
  the preview.
- **`realm workflow run` holds an agent step while its prompt waits; `realm agent` never says `✓`
  for an answer it did not give (issue #625, PR-2a).** The prompt for an agent step takes the
  step's claim (`realm run inspect`: taken by this program, `via run`) and lets it go when the
  answer is typed, the prompt is left, or the command gets SIGHUP, SIGINT or SIGTERM (exit 128 plus
  the signal's number). Another driver does no work for the step meanwhile: `realm agent` waits and
  asks no model, an `execute_step` call is refused (`it is in flight`); `realm run list --stuck`
  lists the run while the prompt waits (`<step>=claim_unknown_age`). `realm agent` asked its model
  and, when the typed answer reached the engine first, printed `✓ → completed` and the other answer
  as its `Result`; it now prints `• Step '<step>' was taken by <program>, and completed; this
drive's answer was not recorded.` (or `… at <time>; …` while the other process holds the step, or
  `… was not run: the run ended (<phase>) …`) — also when another process settled the step, or took
  it over, between the drive's claim and its own write (it printed `✗ Step '<step>' failed: …` and
  stopped; it now goes on) —, and its `Result` line names the program that gave an
  answer it did not: `Result (<step>) — given by <program>, not by this drive:` — which answers it
  gave is read off what its own engine calls recorded, an answer that opened a question included.
  An answer typed at
  the prompt that another process beats to the engine prints `Not run here: step '<step>' was taken
by <program>, and completed; the answer typed here was not recorded.` (it printed `✗ blocked: `).
  Both drivers say what they wait for while another process holds a step: `• Step '<step>' is in
flight, taken by <program> since <time>: waiting up to 60s for the run's record to change.`
- **`realm run advance` says a waiting `realm workflow run` or `realm agent` goes on by itself, and
  prints each guard where the run decided it (issue #625, PR-2a).** After its line for an agent step
  that is ready it prints the line `realm run respond` prints after its commands. A guard decided
  before a later step is printed before that step's `→` line. The library's `advanceRun` takes
  `onGuard`, called with each guard its reply lists in `chained_auto_steps` — decided by the write
  of a step it ran, by the call itself, or first by another call — as the call reaches it (before
  the next step's `onStep`).
- **`realm run advance` never says a step failed that another program settled or took over while it
  ran it (issue #625, PR-2a).** When another program ran the step after this one's claim was freed
  (`realm run reclaim --force`), or took it over, the outcome this program reached is not recorded;
  it prints `• Step '<step>' was taken by <program>, and completed; this program's outcome for it
was not recorded.` (`and failed`; `… at <time>; …` while the other program holds the step;
  `the run ended (<phase>) before …`; or
  `another process removed the claim this program held on it; …`, and the step is owed again), read
  from the record, goes on with what is left, and exits with the code for what is left.
- **`realm run advance` says "failed" only when the run's record lists the step as failed (issue
  #625, PR-2a).** When another program ends the run (`realm run abandon`) while this one runs a
  step, it prints
  `• Step '<step>': the run ended (<phase>) before this program's outcome for it was recorded.` and
  exits with the code for what is left. A claim refused because the record changed after the command
  read it (the run ended, a question opened on another step) prints no line of its own and goes on.
  Every other refusal names the step it is about — the step, or the guard whose settle another call
  had already recorded — as `Stopped: '<step>' failed: <error>` only when the record lists it as
  failed, else as `Stopped: '<step>': <error>` (a question that cannot be shown, a store that
  refused a read or a write, a guard another call passed), or gives the engine's words alone when it
  names no step, and exits 1. The step a refusal is about is not said to be in flight in another
  program when the claim on it is this call's own.
- **`realm run advance` gives the way on from a failed step and names the engine work it left owed
  (issue #625, PR-2a).** On a run that ended with a failed step `realm run resume` takes, the
  run-ended reason goes on `— to make '<step>' runnable again: realm run resume <run> --from <step>`
  (`a failed step` and `--from <one of: …>` for several; a cleanup step is not offered), in the
  `Stopped:` line and in the preview's `Nothing is owed to the engine:` line. When a refusal stops
  the call with engine work still owed, it prints
  `Stopped: the engine still owes '<step>' — to run it: realm run advance <run>`.
- **`realm workflow run`'s detach map offers the ways on that fit the run's state (issue #625,
  PR-2a).** Leaving a prompt (or stalling) prints `Advance:   realm run advance <run> — for what the
engine owes ('<step>'), with no model` when the engine owes work — leaving an `auto` step's prompt
  printed `Drive it: realm agent …` alone, a drive that needs a model —, and in place of `Respond`
  for a question whose time is up and that declares `on_expiry`; `Drive it` only when an agent step
  is ready; the steps that cannot run and the way out when the run cannot go on from here; `Go on:
once '<step>' is no longer in flight, realm run advance <run>` (no `Discard`) for a step another
  program holds; `Resume: realm run resume <run> --from <step>` above `Inspect` for a run an engine
  failure ended with a failed step resume takes (`Ended:` with the operator's ending and its reason
  for a run an operator ended); and `Inspect` and `Discard` alone with nothing ready (the stall
  printed `Drive it`).
- **One rule says which failed steps `realm run resume` takes (issue #625, PR-2a).** Core's
  `resumeWay(run, workflow)` — the run not aborted, `failed` or `abandoned`, the step listed as
  failed, still in the workflow and not a cleanup step — is the one statement of it;
  `realm run purge`'s preview and `realm run inspect` read it, and every offer of `realm run resume`
  reads it through `offeredResumeWay`, which offers it only for a run an engine failure ended. When
  only steps `realm run resume` does not take failed, the refusal says `'realm run resume' takes
none of the steps that failed (<steps>), so it has nothing to run again`. A late answer whose run
  another call ended ends with the same way out (0.46.0 named `realm run resume` for every ended
  run). Core exports `terminalAnswerRefusalMessage(run, workflow)`.
- **Every stop and hand-back gives the way on that fits the run's state (issue #625, PR-2a).**
  `realm run resume` prints `Drive it with:` only when an agent step is ready (it printed it, with a
  model to fill in, for a step only the engine runs). `realm workflow run`'s last line
  `Run complete. Phase: failed` and `realm agent`'s stop on a run that ended with a failed step
  `realm run resume` takes are followed by ` Resume: realm run resume <run> --from <step>`.
  `realm run respond` and `realm run drain` (its refusal of a run that has not ended, and its lines
  after an enactment that left the run open) name an agent step that is ready with its drive and a
  step in flight in another program with the wait (they named neither); `realm run inspect` names an
  agent step that is ready and, on an ended run,
  `Resumable: '<step>' — realm run resume <run> --from <step>`. Over MCP, `advance_run`'s reply and
  an answer's reply on a run that ended with such a step end with
  `To make the failed step runnable again: realm run resume <run> --from <step>` (the command last,
  nothing after it), and the sentence that says what comes next names a step in flight elsewhere:
  `No step is ready: '<step>' is in flight elsewhere — wait for it, then call get_run_state.`.
- **One form for a choice in a printed answer command (issue #625, PR-2a).** `realm workflow run`'s
  hand-back printed `Respond:   realm run respond <run> --gate <gate> --choice ship|hold`; pasted
  into a shell, the `|` is a pipe, so `ship` was recorded unseen and the shell printed only `hold:
command not found`. It now prints `--choice <one of: ship, hold>`, which bash and sh refuse to run
  as printed. Every answer command a command prints — that line, `realm run advance`'s line at a
  question, `realm run drain`'s refusal of a run waiting on one, and the repair clause of a run whose
  workflow cannot be read — comes from one composer, and names the choice itself when the question
  has only one (they printed `<one of: ack>`).
- **A printed command is safe to paste (issue #625, PR-2a).** Every command Realm prints with a
  value in it quotes that value for a POSIX shell: as it is when it holds only
  `[A-Za-z0-9._/:@%+=,-]`, else in single quotes, each `'` written `'\''`, and the empty value as
  `''` — a choice (`--choice 'only one'`, `--choice '$(id)'`, each member of
  `<one of: 'yes>', no>`), a step name (`--from`, `--step`, `--void`), a workflow id and a
  directory. Such a line pasted into a shell records exactly the value it names and runs nothing the
  value holds; a choice with a space was split, and `$(…)` was run. Core exports the quoter,
  `shellWord` (and `quotedCommand`, for a command set in prose quotes); `realm agent`'s re-attach
  flags and `realm run abandon`'s `--params` use it and print as before. `answerOf(action, run)`
  reads the choices from the run's open question. The offer of `realm run resume` ends with its
  command: `To make the failed step runnable again: realm run resume <id> --from <step>`; in the
  refusal of an answer to a run that ended, the purge preview comes first.
- **`realm run advance` says a guard that failed the run, and exits 1 (issue #625, PR-2a).** A guard
  the call decided whose path found nothing ends the run `failed`; the command prints
  `Stopped: '<guard>' failed: <reason>` and exits 1, as for an `auto` step that failed.
- **One rule for "another program got there first" (issue #625, PR-2a).** Core exports the stop
  kinds a loop meets on a step it picked or ran, `STOP_KINDS` (`taken`, `ran_elsewhere`,
  `run_ended`, `claim_removed`, `question_opened`, `not_eligible`, `capability`, `failed`,
  `refused`), and the one classifier every loop reads, `classifyStop(reply, step, record)`, with the
  record re-read after the reply; `advanceRun`, `realm run advance`, `realm agent` and
  `realm workflow run` read it, and none keeps its own list of codes. On the first six kinds the
  loop goes on with what is left, and the reply it ends on is composed from the record it re-read:
  `execute_step`'s chain no longer returns the version, phase and next actions it first read after
  another program ran a step to its end, never `STATE_STEP_NOT_ELIGIBLE` for a run another program
  ended or a question it opened before this call's claim, and `agent_action: "stop"` when the run
  ended so (`advance_run` composes its reply the same way). `advanceRun` gains
  `onNotRecorded(step, kind, run)`. `realm agent` and `realm workflow run` say a step another
  process settled, took over, freed or ended the run on with `realm run advance`'s line, never
  `✗ … failed`; `realm agent` says the drive's answer was not recorded also when another process
  removed its claim, and never that a run another process ended stays open; `realm workflow run`'s
  prompt says a step waits behind a question another process opened. `realm run advance` at an open
  question runs nothing it does not print.
- **Where one `realm run advance` call stops, said wherever several owed steps are named (issue
  #625, PR-2a).** One call runs the owed steps one at a time, and the steps the run owes after them,
  and stops at the first step that opens a question, fails or ends the run. Each line that names
  several owed steps ends with `until a step opens a question, fails or ends the run`: `realm
workflow run`'s `Advance:` line, `realm run advance`'s preview and its `the engine still owes`
  line, `realm run inspect`'s `Owed to the engine` line, `realm run respond`, `realm run resume` and
  `realm run drain`; over MCP, the sentence after `Owed to the engine: …`, the `advance_run`
  action's `human_readable`, and an expired question's `then run what it leaves owed`. A line that
  names one owed step has no such clause.
- **`realm run advance` prints the cleanup steps' outcomes (issue #625, PR-2a).** When the run ends
  during the call and has cleanup steps, one line per cleanup step its ending ran,
  `finalizer '<name>': <status>`, comes just before the phase line — from the composer `realm run
respond` prints them with (`finalizerOutcomeLines`, exported). A cleanup step an earlier ending
  already settled is not run again and gets no line.
- **The protocol no longer forbids `execute_step` for an `auto` step (issue #625, PR-2a).**
  `get_workflow_protocol` gains a fifth standard rule, `When next_actions names advance_run, call
it: the engine owes steps it runs when you call advance_run.`, and an `auto` step's
  `agent_involvement` reads
  `none — the engine runs this step; when next_actions names advance_run, call it`. It said
  `… do NOT call execute_step for it`, but `execute_step` called by name runs it. A guard step and a
  cleanup step keep `do NOT call execute_step for it`.
- **Two stop lines say what is true (issue #625, PR-2a).** `realm workflow run` said `No eligible
steps in phase 'running'. Workflow stalled.` when the engine owed work the command does not run (a
  guard, for one); it now says `The engine owes '<step>', which this command does not run.`, and
  its map starts `Engine work owed`. `realm agent` said `Run ended in phase: running` of a run that
  had not ended; it now says `✗ The drive stops: <why>. Run <id> stays open (phase '<phase>'): see
realm run inspect <id> — or end it: realm run abandon <id>`, its reason in `realm run advance`'s
  words. A run that ended still gets `Run ended in phase: <phase>`.
- **The way out of a run that cannot go on is true for an input its schema refuses (issue #625,
  PR-2a).** The engine gives an `auto` step the run's params when it has no `depends_on`, and no
  input when it has. The way out gives each refused step's own way, in the workflow's order, then
  the run's once: `for '<step>', start a run with params that fit, or correct its input_schema and
register the workflow again` (no `depends_on`); `for '<step>', the engine gives it no input, so
correct its input_schema and register the workflow again` (with `depends_on`); for a step that
  uses its `input_map`, `for '<step>', correct its input_map or its input_schema and register the
workflow again`, after `start a run with params that fit, or` when the refused key is built from
  the run's params (issue #688); and `for '<step>', correct the workflow and register it again`
  beside them for a refused `trust` or precondition. Each step's own way reads the same on every
  surface; it never names `execute_step`. When every refused step is refused for its `trust` or a
  precondition, it is the one way out the owed-call entry above gives. `cannotRunWayOut`,
  `cannotRunWayOutTools`, `cannotGoOnLines` and `describeNext` take the run's workflow.
- **`advanceRun` and `execute_step`'s chain name the guard that ended the run, whoever decided it
  (issue #625, PR-2a).** When the call's own loop decides a guard that ends the run — one pending
  after `realm run resume --from <guard>`, for one — the reply carries `guards` and `ended_by`, as
  when a step's write decides it (0.46.0 left them out); the new `advance_run`'s reply too.
- **A cleanup step under another drainer's lease is said as held (issue #625, PR-2a).** Every line
  that names a pending cleanup step and the command that runs it — `realm run inspect`,
  `realm run advance`, `realm run respond`, the MCP replies and `get_run_state`'s `cleanup_pending`
  (with `held_until`) — says, while another drainer's lease on it has not passed, `held by another
drainer's lease until <time> (realm cannot tell whether it is still running) — after <time>: realm
run drain <id> --force` (over MCP: `— after <time>, 'realm run drain <id> --force' runs it …`).
  `pendingCleanupWay` and its line and sentence take the call's `now`. A drain that halts at such a
  lease warns `⚠ finalizer '<name>' left pending — held by …`, and `realm run drain --force` prints
  the held line and exits 1 — it said `has no pending finalizers. Nothing to drain.` and exited 0.
- **realm-testing's runner records what the engine records (issue #625, PR-2a).**
  `runFixtureTests` (and so `realm workflow test`) runs the engine's work — guards, `auto` steps,
  an expired question's declared `on_expiry` — through `advanceRun` with the fixture's registry,
  in the engine's order: every step that can run, then one attempt of a step whose handler or
  adapter has no stand-in, which fails the fixture with the engine's message. A bare `auto` step the
  runner named recorded `{}`, so a fixture whose later step read its output (a precondition, for
  one) stalled where the run completes; it now records its dependency's output, or the run's params.
- **`realm run respond` says only the cleanup steps its answer's ending ran (issue #625, PR-2a).**
  The rule `realm run advance` follows now holds for every caller of the one composer:
  `realm run respond`, the reply in a Slack gate thread and `realm workflow run`'s prompt name only
  the cleanup steps the answer's ending ran or left pending. After `realm run resume`, an answer
  that ended the run again printed `finalizer '<name>': completed` for a cleanup step that ran at
  the first ending. Core exports `finalizerOutcomeLines(run, before)`; `describeAnswerEnding`
  requires `before` (the record read before the call).
- **`realm run purge` counts a run as resumable by resume's own rule (issue #625, PR-2a).** A run
  whose only failed step is a cleanup step (`realm run resume --from` refuses it) was counted as
  `resumable via 'realm run resume'`; the count now reads core's `resumeWay`.
- **Every surface gives the way on for the states the record and the view can express (issue #625,
  PR-2a).** A step that waits for an open question's answer is named — `realm run advance`'s
  `Stopped:` and preview lines (`a question is open ('<step>' waits for its answer) — …`),
  `realm run inspect` (`Question open on '<step>': …`), MCP replies at the question and
  `get_run_state`'s `waiting_on_answer`. Cleanup steps an ending left `pending` are named with the
  command that runs them (`realm run drain <id> --force`) by `realm run advance`,
  `realm run respond`, `realm run inspect`, `realm workflow run`, `realm agent`, and MCP replies and
  `get_run_state`'s `cleanup_pending`. An expired question's preview says the call then runs what
  its default leaves owed. `realm run drain` at a question says that after the answer
  `realm run respond` names what the run owes next (it named only `realm run abandon`). `start_run`,
  `execute_step` and a late answer whose expiry's guard failed the run end with
  `To make the failed step runnable again: realm run resume <id> --from <step>`, and `get_run_state`
  gives `resumable`.
- **No printed command is followed by punctuation a paste would carry (issue #625, PR-2a).** A line
  that ends with a command ends there: `realm run drain`'s `To end the run: realm run abandon <id>`
  carried a full stop into the id, and `realm run abandon`'s `--choice <one of: …>` one into the
  choice. `realm run drain` prints its way out on the line after its command.
- **`realm agent`'s stop on a step another program holds gives the way on (issue #625, PR-2a).**
  After the in-flight line it prints `  Go on:     once '<step>' is no longer in flight, realm agent
--run-id <run> <flags>`, with the flags it was started with, as `realm workflow run`'s hand-back
  gives `realm run advance`; it offered only `realm run reclaim … --force`.
- **`realm workflow run`'s detach map says a waiting `realm agent` goes on by itself (issue #625,
  PR-2a).** Under its `Drive it:` line it prints the line `realm run respond` and `realm run advance`
  print after theirs: `If a realm workflow run or realm agent is still waiting on this run, it goes
on by itself; the line above is for when none is.`
- **A late answer that names the choice the question's expiry recorded says so in its fields
  (issue #625, PR-2a).** `submit_human_response`'s `status: ok` reply (`answer_recorded: false`)
  carries `error_details` (`winning_choice`, `resolved_by: "timeout"`) and, while the run goes on,
  ends its `context_hint` with what the run owes, as the refusal of another choice does; it had
  neither.
- **`advance_run` says which guards the expiry it carried out decided (issue #625, PR-2a).** Its
  `context_hint` reads `… its expired question was carried out as declared, and that decided guard
'<guard>' (see warnings); no other step ran. …`.
- **`realm run respond` says a waiting `realm workflow run` or `realm agent` goes on by itself
  (issue #625, PR-2a).** After the line that names a command (`Owed to the engine: …`, `An agent step
is ready: …`) it prints `If a realm workflow run or realm agent is still waiting on this run, it
goes on by itself; the line above is for when none is.` The run's record does not show whether one
  is waiting.
- **A run an operator ended is never offered `realm run resume` (issue #625, PR-2a).** Resuming an
  abandoned run erases the operator's ending and its reason and records no one and no reason for the
  undo, so no surface offers it: the refusal of an answer to the run, an answer's reply, the
  `execute_step`, `advance_run` and `start_run` replies on the run, `realm run respond`,
  `realm run advance` and the hand-back of `realm workflow run` and `realm agent` (` Ended: …` in
  place of ` Resume: …`) say instead `An operator ended this run, with the reason "<reason>"; to run
the work again, start a new run.` — the reason on one line, its control characters escaped. (The
  refusal of an answer named `'realm run resume'` for every ended run.) `get_run_state` gives
  `resumable` only for a run an engine failure ended; it still gives the ending as `terminal_reason`
  and `sealed_by_arm`. `realm run inspect` prints `Resumable:` for such a run, followed by `—
resuming erases the operator's ending and its reason, and records no one and no reason for the
undo`; `realm run purge` still counts it as resumable. `realm run resume` itself is unchanged.
  Core exports `offeredResumeWay` and `operatorEndingSentence`.
- **A different answer to a question whose expiry chose says so, whichever call carried the expiry
  out (issue #625, PR-2a).** `submit_human_response` (and `realm run respond`, the prompt of `realm
workflow run`) refuses it with `Gate '<gate>' was settled by timeout with choice '<c>' — your
choice '<other>' was not recorded.` and `error_details.resolved_by: "timeout"`, as the call that
  carried the expiry out is refused; when an earlier call had carried it out, the refusal said `was
already resolved with choice '<c>'` and had no `resolved_by`, as for a person's answer.
- **An answer to a run that has ended names the way out that kind of ending has (issue #625,
  PR-2a).** `STATE_RUN_TERMINAL`'s message is
  `Run '<id>' is terminal (<phase>); cannot submit a gate response — …`: nothing for a completed run
  (`it completed, and nothing is owed.`), or, when its ending left a cleanup step pending, that step
  and the command that runs it; the preview of `realm run purge <id>` for an aborted one; that
  preview, then
  `To make the failed step runnable again: realm run resume <id> --from <the failed step>` (or why
  resume has nothing to run), for a failed one in which a step failed; for an abandoned one, that an
  operator ended it, its reason, and that a new run runs the work again, then that preview. The
  purge it names is the preview, `'realm run purge <id>' previews what it would remove`, never
  `--force`. It offered `realm run resume` for every ended run, which refuses completed and aborted
  ones and any with no failed step.
- **Repeating the choice a question's expiry recorded says so over MCP (issue #625, PR-2a).**
  `submit_human_response` replies `the outcome matches your choice, but it was settled by timeout;
your response was not recorded.` (`answer_recorded: false`), the sentence `realm run respond`
  prints, where it said `… was already resolved with choice '<c>' — no action was taken.`
- **A run that cannot be read is answered alike by the library and the MCP tools (issue #625,
  PR-2a).** `executeStep`, `submitHumanResponse` and `advanceRun` name the cause
  (`Failed to load run from store: <its message>`; 0.46.0 said it bare, or threw). `execute_step`,
  `submit_human_response` and `get_run_state` answer `ENGINE_STORE_FAILED` with that message where
  they answered `ENGINE_INTERNAL` (or, `get_run_state`, no code) with the bare parse error; the new
  `advance_run` does the same.
- **`realm agent` carries out a question already past its time before announcing it (issue #625,
  PR-2a).** On a run whose question's time is up and whose `on_expiry` the engine carries out,
  `realm agent` no longer prints the gate, `Waiting for approval...` and `realm run respond …
--choice` commands an answer could not be recorded through: it carries the expiry out first and
  prints `⚠ gate '<g>' on '<s>' had expired <how long> before this call — this agent call first carried out its declared … (enacted_via: agent).`,
  then runs what the expiry made owed. A question whose time is not up is announced as before.
- **BREAKING — the owed call replaces three silent states (issue #625, PR-2a).** `get_run_state`'s
  `next_actions_status` value `auto_pending` (documented as "not awaiting the agent") is removed and
  replaced by `advance_owed`.
  - `advance_owed` is set exactly when the act is present and no agent step is ready, unless a
    step's claim is past its time: the status is then `claim_stale`, with the act still in the list.
  - With an agent step ready, the status is `ok` and the act is in the list.
  - An `auto` step with a `handler` is no longer turned into a next action naming the handler (no
    client can call it).
  - A deduped `start_run` (an idempotency-key match) runs nothing; only the creating call runs work.
  - The match's reply names what the run owes.
  - The match's `context_hint` says what comes next after `Matched existing run …`, in the creation
    reply's words, the way out included.
  - A bare `auto` step the ENGINE runs records the output of its single `depends_on` step (no
    `depends_on`: the run's params; several: `{}`), instead of a copy of whatever the driven step's
    caller returned.
  - That output is identical for every bare step in the examples.
  - It is different for a bare step two hops from the driven step.
  - It is different for a second `auto` step with no `depends_on`: it now gets the run's params,
    where it got `{}`.
  - It is different for `realm workflow test` fixtures: realm-testing's `createAgentDispatcher`
    returned `{}` for a chained bare step, which now records its dependency's output.
  - Every host now follows one rule, where MCP copied the params and realm-testing gave `{}`.
  - The four "N step(s) now available." sentences now name what is next: `Ready for the agent: …`,
    `Owed to the engine: … — call advance_run.`, and each engine step that cannot run —
    `'<s>' cannot run (<check>): <why>.`, or `cannot run here (capability)`.
  - `No step is ready.` is said only when none of these holds.
  - A call that runs nothing says the same after `nothing ran.`.
  - An `input_schema` refusal in the view names the field and what it must be
    (`Invalid input for step 'x': 'n' must be number`).
  - `executeStep`'s own message is unchanged.
  - `start_run_batch`'s `started` entries carry `next_actions`.
  - `realm run respond` prints the derived phase, the answerer the record holds
    (`answered by <name> (as stated)`; `answered by (not stated)` when `--by` was given and the
    record holds no name), and the owed line.
  - The owed line says `runs it` / `runs them` by count; `the step` / `the steps` on drain and
    resume, and in the act's own words.
  - `realm run inspect`, `realm run drain` and `realm run resume` name the owed steps too.
  - `realm run drain`'s no-gate way out names `realm run advance` before `abandon`.
  - `realm agent` runs the engine's steps through `advanceRun` at the top of each iteration.
  - `realm agent` picks only agent steps itself.
  - An engine step that cannot run is named once per drive, and the drive goes on with the ready
    agent steps.
  - A step refused before its claim (trust, precondition, input schema) is named
    `• Step '<s>' cannot run (<check>): <why>`.
  - A capability-blocked step is named `• Step '<s>' cannot run here (capability): <why>`.
  - When nothing else can run, the drive stops on the first such step in definition order.
  - For a refusal before the claim, the drive no longer prints `→ [auto] <s>` and
    `✗ Step '<s>' failed`: the step did not run, and does not fail.
  - Nor does it print `Run ended in phase: running`: the run did not end.
  - One write-free call reads the engine's refusal.
  - An input its schema rejects is recorded as the same `validation_rejected` drive failure as
    before, so `realm run list --stuck` still names it.
  - ONE line closes the drive, exit 1:
    `✗ The drive stops: nothing else can run, and '<s>' cannot run (<check>). Run <id> stays open (phase '<phase>'): correct the workflow, register it again, then realm run advance <id> — or end it: realm run abandon <id>`
  - For a step refused for its input schema, that line gives the step's own way (see the way-out
    entry below).
  - Before, a precondition refusal made the drive re-run the step forever.
  - A capability block keeps its own exit (`⚠ … is blocked … re-attach`).
  - Each drive that has nothing else to run attempts the step once.
  - The capability check reads the freshest fact: the caller's extensions, else the run's
    `capability_blocks` record of the last attempt
    (`handler '<name>' was not registered in the runner that last attempted it`), else unknown.
  - A step's or an answer's reply judges it with the call's own extensions, the fact `get_run_state`
    reads on the same server.
  - So `realm run inspect` offers `realm run advance` only for a step it can run.
  - So a completed step's reply names a next step that cannot run instead of
    `Waiting for other steps to complete.`.
  - So `get_run_state` reports `blocked_on_capability` exactly when the view refuses an owed step
    for capability and offers no act.
  - A server that has the handler says `advance_owed`, with the old record still in
    `capability_blocks`.
  - An engine step that fails keeps today's disposition, and no model call follows.
  - `realm run advance` prints one `Stopped:` line per reason that holds; none when the run
    completed.
  - A step another program holds is a reason, and the preview says `In flight:`.
  - `realm run advance` exits 1 when a step cannot run, whether or not anything else was owed.
  - A handler or adapter that is not registered is attempted once, after every other owed step, so
    the run records which one is missing.
  - That reply's `next_actions` are rebuilt with the call's registry, so they do not offer the act
    for it.
  - A `start_run` whose new run's first engine step is blocked that way replies `status: ok` with
    the creation reply, where it replied with the block's error.
  - Its `context_hint` names the step, and the block's message is in `warnings` in place of that
    step's pre-flight warning.
  - A step that fails still gives the error reply, and `advance_run` replies with the block's
    error.
  - `realm run advance` says `an agent step is ready: '<s>' — drive it` for one ready agent step and
    `agent steps are ready: … — drive them` for several, followed by the drive command with the
    model flags to fill in: `with realm agent --run-id <id> --provider <provider> --model <model>`
    (since #676, `realm agent --run-id <id>` alone is refused for having no model).
  - Its preview says `not comparable — the run has recorded no project code yet` when the run has
    recorded no project code (`not comparable with the run's last record` otherwise).
  - A reply from `advance_run` or `execute_step` ends with
    `'<s>' was claimed by another process, so it did not run here.` for each step another process
    held when the call tried to claim it.
  - The auto-step chain has no depth limit (each step runs at most once per call).
  - Pre-claim refusals (trust, precondition, input schema) are one function shared by `executeStep`
    and the view.
  - **Upgrading:** a client that read `next_actions_status: auto_pending` reads `advance_owed` and
    calls `advance_run` (or runs `realm run advance`); a fixture or workflow that relied on a bare
    `auto` step's copied output, or on `{}` for a second step with no `depends_on`, gets its
    dependency's output, or the run's params.

- **BREAKING — `@sensigo/realm-testing`'s fixture runner (`runFixtureTests`, `realm workflow test`)
  gives an `auto` step the input the engine gives it in a real run (issue #625, PR-2a).** An `auto`
  step with no `depends_on` receives the run's params; it received `{}`, so a fixture whose first
  `auto` step validates the params failed with `Invalid input for step '<step>'` where the same run
  completes over MCP. An `auto` step with `depends_on` still receives `{}`. **Upgrading:** a fixture
  that relied on the empty input (an `input_schema` that refused the params on purpose) now sees the
  step run.

- **BREAKING — `advanceRun` takes the owed call's options (issue #625, PR-2a).** Version 0.46.0
  exported `advanceRun(store, definition, options: ExecuteChainOptions, state?: AdvanceRunState)`
  and the type `AdvanceRunState` (issue #625 PR-1; see 0.46.0's notes). It is now `advanceRun(store,
definition, { runId, registry?, traceBufferStore?, driver?, now?, onStep?, onTaken?, onExpiry?,
onNotRecorded?, onGuard?, caller?, command? })` (type `AdvanceRunOptions`): it runs what the
  engine owes on a run — its eligible guards, then its eligible `auto` steps — from the stored
  record. The `state` argument and `AdvanceRunState` are removed.
  - `onTaken` is told each step another process held when the call tried to claim it; the call
    re-reads the record and goes on. `onExpiry` is told the line that says the call carried out an
    expired question, before any step runs.
  - `caller` names the caller — `advanceRun` (the default: a program's own call), `advance_run`
    (the MCP tool), `advance` (`realm run advance`), `start_run` or `agent` — on the reply's
    `command` and on that line's `enacted_via`. Any other value throws a `WorkflowError`
    (`VALIDATION_CALLER_INVALID`, category `VALIDATION`, a new code) before anything is read or
    written, naming the value and the five words: a program in plain JavaScript gets no type
    error, and the word would otherwise reach the reply and the line (`this undefined call …`).
    Core exports the types `AdvanceCaller` and `EnactedVia` (new: every `enacted_via` word; see the
    expiry-line entry), `ENTRY_CALLERS` (each function's words) and `expiryCarriedOutLine`, the
    line's one composer.
  - **BREAKING:** a run it cannot read gets an error reply, as from `executeStep` — never a throw:
    `STATE_RUN_NOT_FOUND` for a run that does not exist (labelled with the call's `command`,
    `run_version: 0`); an error the store throws as a `WorkflowError` keeps its code, and any other
    is `ENGINE_STORE_FAILED`, naming its cause (`Failed to load run from store: <its message>`; it
    said `Failed to load run from store` alone). `executeStep`, `executeChain` and `advanceRun` share
    the one rule; such a reply names no `run_phase`.
  - **BREAKING:** `executeChain` answers a record it cannot read with that error reply (the step in
    `stopped_step`) where it threw the store's error (a JSON parse error, an I/O error, any
    `WorkflowError` but `STATE_RUN_NOT_FOUND`, which it already answered). `realm agent` is
    unchanged for the operator: on such a reply it raises the store's failure inside the step's
    attempt, so the drive records the step's billed calls on its last-resort entry and the failure
    propagates, as when the read threw (the entry's message now names the cause after `Failed to
load run from store: `).
  - **Upgrading:** pass `runId` and the optional fields above. `AdvanceRunOptions` has no
    `dispatcher` or `params` (the engine runs only its own steps, with the input it gives them);
    `caller` names the call, and `command` only labels the reply (default: the caller). Read
    `status: 'error'` on its reply as on its siblings'; it does not throw for a missing run.
- **BREAKING — a refusal before the claim says what can be called instead (issue #625, PR-2a).** A step
  `executeStep` refuses before its claim — a failed precondition (`blocked`) or an invalid `trust`
  (`error`, `VALIDATION_TRUST_VALUE`), an agent step or an `auto` step — now carries the run view's
  `next_actions`, and `blocked_reason.eligible_steps` names the steps that can be called now, never
  the refused one. Its `agent_action` is `resolve_precondition` when there is something to call,
  `report_to_user` when there is not.
  - On 0.46.0 a failed precondition replied `agent_action: "stop"` ("make no further calls for this
    run") with `next_actions: []` and the refused step among `eligible_steps`, and a `trust` refusal
    gave no `next_actions` — even when another step was ready.
  - Every other `blocked` reply's `eligible_steps` also names only the steps that can be called.
  - **Upgrading:** a client that stopped on this reply's `stop` now gets `resolve_precondition` and
    `next_actions` when another step can run: follow `next_actions`. With nothing to call, the reply
    says `report_to_user`. A step that is not ready follows the same rule (the next entry).
  - Core exports `callableSteps`, the steps a caller can call now.
- **BREAKING — a step that is not ready says why, and what can be done instead (issue #625,
  PR-2a).** `executeStep` (and `execute_step`) on a step that is not eligible now replies with the
  run view's `next_actions` — the steps that can be called, or, behind an open question, that
  question's answer (`submit_human_response`, without a `claim_token`). Its `agent_action` is
  `resolve_precondition` when there is something to do, `report_to_user` when there is not, and
  `stop` on a run that has ended. Its `context_hint` says why:
  `Step '<s>' cannot be called now: <why>.` — it waits on the question on step '<q>' (its choices),
  a step it depends on cannot run (named; then the way out when the run cannot go on), its
  dependencies are not settled (named), it has already completed, failed or been skipped, it is in
  flight (claimed by another call), it waits on a question whose time is up (call advance_run), the
  run has ended, or it is not a step of the workflow.
  - On 0.46.0 every such reply said `resolve_precondition` and
    `Step '<s>' is not eligible in the current run state.`, even with nothing to call; with nothing
    to call, its `blocked_reason.suggestion` read
    `No eligible steps available. Check run_phase and completed_steps.` It now says
    `No other step can be called now.`; beside 0.46.0's
    `Call one of the steps indicated in next_actions instead.` come
    `Answer the open question first, as next_actions says.`,
    `Call advance_run, as next_actions says.` (when `next_actions` holds only `advance_run`) and
    `Call one of the steps indicated in next_actions, or advance_run, instead.` (when it holds steps
    and `advance_run`); the act is never called a step.
  - **Upgrading:** a client that matched the old hint, or followed `resolve_precondition` into an
    empty `next_actions`, follows `next_actions`; with `report_to_user`, it shows `context_hint` to
    the person.
- **BREAKING — every reply that meets an open question names it (issue #625, PR-2a).** A reply
  whose `next_actions` the engine composes from the run's view now holds the question's answer,
  `submit_human_response` (without a `claim_token`: only the reply that opens a question carries
  one), and its hint says `Waiting on the question on step '<q>' (choices: <a>, <b>) — answer it with
submit_human_response.` (then the steps it holds, if any), where 0.46.0's replies offered nothing
  (a step's reply said `Waiting for other steps to complete.`).
  - `get_run_state` at `awaiting_human`: `next_actions` holds that entry (0.46.0: empty).
  - The entry's text says where the question's text is: `The question's text, when its gate declares
a message, is get_run_state's pending_gate.resolved_message.`, and who passes a token back: `The
conversation that opened the question passes back the claim_token it was given then, when it was
given one.` The reply that opens a question, which carries the `gate` object, is unchanged.
  - `start_run` matched by its idempotency key at an open question: the entry, and the hint names
    the question. `submit_human_response` with a gate id that is not the open one: the refusal holds
    the open question's entry (0.46.0: nothing to call) — see the next entry.
  - `advance_run` and `advanceRun` at an open question run nothing and reply with that entry and
    hint, with no `agent_action`; `realm run advance` prints its `a question is open — realm run
respond …` line from that reply.
  - `describePending`'s view carries `open_question` (`step`, `gate_id`, `choices`), whenever the
    run waits on a question. Core exports `answerAction` (the one composer of the answer
    instruction; the reply that opens a question calls it with its token, unchanged), `answerOf`,
    `openQuestionOf`, `answerableQuestion`, `openQuestionWords`, `notCallableReason` and the type
    `OpenQuestion`.
  - **Upgrading:** a client that read an empty `next_actions` at a question as "nothing to do" now
    gets the answer: show the question to the person and send their choice, or keep waiting.
- **BREAKING — an answer with the wrong gate id routes by what can be called, and names the open
  question (issue #625, PR-2a).** `submit_human_response` (and `submitHumanResponse`) with a gate id
  that is not the open one now replies `agent_action: "resolve_precondition"` when `next_actions`
  holds something to call, `report_to_user` only when it is empty (0.46.0: always
  `report_to_user`). Its `context_hint` follows the message with the open question's step and gate
  id — `The open question is on step '<s>' (gate '<g>') — answer it as next_actions says.` — or,
  when that question's time is up and it declares `on_expiry`,
  `The question on step '<s>' (gate '<g>') can no longer be answered: its time is up — call
advance_run to carry out its declared <on_expiry>.`, with `advance_run` in `next_actions` in place
  of an answer that could not be recorded; or `No question is open on this run.`
  - The other refusals of an answer keep `report_to_user`: a different choice already recorded, a
    late answer the expiry beat, a choice the question does not offer, a run that has ended.
  - The two whose choice was not recorded — a different choice already recorded, a late answer the
    expiry beat — end their `context_hint`, when the run goes on, with what the run owes, in the
    words a recorded answer uses (`… your choice '<c>' was not recorded. Owed to the engine: '<s>' —
call advance_run.`); `next_actions` holds it, as before. `realm run respond`'s late answer
    prints, after `Not recorded:`, the lines an answer in time prints after `Responded:` (the
    `Owed to the engine: … — realm run advance <id> …` line, a ready agent step, the steps that
    cannot run).
  - **Upgrading:** a client that stopped on this refusal's `report_to_user` follows `next_actions`.
- **BREAKING — the run's view needs the clock (issue #625, PR-2a).**
  `buildNextActions(definition, run, registry, now)` takes `registry` and `now` as required
  arguments (`registry` may be `undefined`); 0.46.0's `buildNextActions(definition, run)` took
  neither. The new `describePending` takes the same four. A view built without a clock assumed no
  question had expired, so a reply could offer an answer that could no longer be recorded; every
  reply now passes its call's clock.
  - **Upgrading:** pass `registry` (or `undefined`) and `new Date()`.
- **BREAKING — the expiry line says what this call did, and core prints nothing (issue #625,
  PR-2a).** The line a call adds to its `warnings` when it carries out an expired question's
  `on_expiry` now reads `gate '<g>' on '<s>' had expired <how long> before this call — this <call>
call first carried out its declared settle_default: the default choice '<c>' was recorded
(enacted_via: <via>).`, or `… its declared abort: the run ended …` (0.46.0: `… — enacted declared
<on_expiry> before this execute_step call (enacted_via: execute_step).`, whichever call carried it
  out). `<call>` names the call, and `enacted_via` is the same word: the MCP tool (`execute_step`,
  `advance_run`, `start_run`, `submit_human_response` for a late answer), the CLI command (`advance`
  for `realm run advance`, `respond` for `realm run respond`, `agent` for `realm agent`, `run` for
  `realm workflow run`), or, for a program's own call, the library function: `advanceRun`,
  `executeStep`, `executeChain`, `submitHumanResponse` or `executeEngineStep`.
  - **BREAKING:** a late answer's `enacted_via` is `submit_human_response` over MCP (0.46.0:
    `submit`), and a program's own `executeStep`, `executeChain` and `submitHumanResponse` name
    themselves (0.46.0: `execute_step`, `submit`). `executeStep`, `executeChain`,
    `submitHumanResponse` and `executeEngineStep` take a `caller` option, a word from the
    function's own list (`ENTRY_CALLERS`) — the MCP tools and the CLI pass theirs; any other value
    throws `VALIDATION_CALLER_INVALID` before anything is read or written. Core exports the types
    `StepCaller`, `ChainCaller`, `AnswerCaller` and `EngineStepCaller`. Each list holds only the
    calls that are made: `executeStep` takes `executeStep` or `agent`, `executeEngineStep` takes
    `executeEngineStep` or `agent`.
  - `executeEngineStep` admits its own call, first: its store, registry, driver and `caller` are
    checked as `executeEngineStep`'s, before its check that the step is `auto`, and a refusal names
    it — `executeEngineStep's caller is one of executeEngineStep, agent; it was given
'<value>'. Nothing was read or written.`
  - A late answer's line is this one too (0.46.0: `gate '<g>' expired <n>m ago and was enacted
(settle_default: '<c>') before this response arrived — enacted_via: submit.`). When another call
    had already carried the expiry out, it says so: `… had expired <how long> before this call —
another call had already carried out its declared …`.
  - The engine no longer writes that line, or the could-not line, to stderr. A store that cannot
    carry the expiry out now gives a line in `warnings` too: `gate '<g>' on '<s>' had expired, but
this <call> call could not carry out its declared <on_expiry> (<error>); it went on with the run
as it was.`
  - `realm run advance` prints the expiry line when it carries the expiry out, before the steps it
    led to, and every other line of its reply's `warnings` as `⚠ <line>` after the steps it ran.
  - `realm run respond`, answering after the time is up, prints the line first when this answer
    carried the expiry out — `⚠ … this respond call first carried out its declared … (enacted_via:
respond).` — before the refusal (stderr) or the same-choice sentence (stdout).
  - `realm workflow run`'s prompt (`this run call …`) and a Slack reply to `realm agent`
    (`this agent call …`, posted in the gate's thread and printed) say it the same way, through the
    one composer: **BREAKING**,
    `describeAnswerEnding(reply, run, { gateId, via, before, now, workflow? })` (0.46.0: two
    arguments) takes the gate, the caller's word, the record read before the answer and the call's
    clock; a late Slack reply now posts these lines and stops waiting, in place of
    `Couldn't record your response … Try again`.
  - **Upgrading:** a program that matched the old text, or read the line from stderr, reads the
    reply's `warnings`.
- **A late answer is told how late it was (issue #625, PR-2a).** The expiry line says how long
  before the call the question's time was up — `had expired 15s before this call`, in seconds under
  a minute, then minutes, hours and days — on every call that carries an expiry out (the lag 0.46.0
  printed as `expired <n>m ago`, which read `0m` under a minute). A late answer that finds the
  expired question still open gets `error_details.expired_at` (the question's `expires_at`) and
  `error_details.overdue_ms`; `realm run respond`, the Slack gate notifier and `realm workflow
run`'s prompt print the line from them. Core exports the one formatter, `formatDuration`.
  - `realm run drain` says how long ago a gate expired in seconds under a minute (`gate expired 12s
ago`; it printed `0m`).
- **`realm run list --stuck` names the command for an expired question the engine carries out
  (issue #625, PR-2a).** `gate_expired(settle_default)` and `gate_expired(abort)` now end with
  `(realm run advance)`; the finding-only label keeps `(realm run respond)`.
- **`realm run respond` and `realm run advance` say when there is no project code, and when
  `--project` was not used (issue #625, PR-2a).** For a workflow whose own project folder holds no
  `realm.yaml` and no extension module, they say `with no project code (nothing to load under
<folder>)`. A `--project` given for a workflow with its own project folder is named in one line:
  `--project <dir> was not used: workflow '<id>' has its own project, <folder>, and its code is
loaded from there.`, or `… <folder> (no project code there).` when that folder holds none. Their
  `--project` help says it is used only for a workflow registered without a project folder.
- **`realm run inspect` says `no answer in time` for an answer the gate's expiry wrote (issue #625,
  PR-2a).** The line reads `Answer: <choice> · settled by the gate's expiry (no answer in time)`
  (0.46.0: `(no one answered)`, false when an answer came after the time was up and was not
  recorded).

- **The npm packages no longer include test-only files.** `@sensigo/realm`, `@sensigo/realm-cli` and `@sensigo/realm-mcp` published 32 test-only files: the test helpers under `dist/**/test-support/` (two stand-in model servers, an MCP server entry, a journey helper, and the helper that marks test doubles) and the CLI's tool-schema fixtures under `dist/agent/fixtures/`. No product code used them and the packages' `exports` never exposed them; nothing else in the packages changes.

### Fixed

- `realm listen` no longer starts a second `realm agent` on a run a redelivered webhook matches after
  the duplicate window (for example GitHub's Redeliver), or when two copies of one delivery arrive
  together, and no longer writes to that run; it answers `200` with `status: deduplicated`, the run's
  id and its phase (#735).
  - A retry of a delivery whose agent failed to start gets the same `500` (`spawn_failed`) again,
    whatever its values. To recover, purge that run (`realm run purge <run-id> --force`) and
    deliver the event again: it starts a new run at once. When two copies of the delivery arrived
    together, one can be answered `200`; its retries then get the bare `200` `status: deduplicated`
    until the duplicate window has passed, then the `500` again, and a delivery after a purge starts
    a new run only once the window has passed.
  - A redelivery no longer starts an agent for a run whose agent stopped; drive that run with
    `realm agent --run-id <run-id>`.
  - A later delivery under the same ID with other values, after the duplicate window, is logged at
    `warn`, and its reply says `params_differ: true` (a delivery whose agent failed to start gets its
    `500` instead).
- `realm listen` no longer stops when a delivery's workflow folder is missing or it has no
  permission to enter it: the run is ended as failed, the request gets `500` `spawn_failed`, as for
  any agent that cannot be started, and listen keeps serving. Started inside the workflow folder
  (`realm listen`, `realm listen ./`), it no longer answers `202` and starts an agent that cannot
  run when that folder is removed; it keeps the folder's full path, so a folder created again at
  that path is used again. Upgrading from 0.46.0, which kept serving a folder renamed away while
  it ran (its old contents, for every later event): a delivery that arrives while the folder is
  missing is now answered `500`, and its retries keep getting `500` until that run is purged
  (`realm run purge <run-id> --force`). The `webhook: spawn failed` line now names the workflow
  folder as a full path (#744).
- `realm agent --run-id` on a run that has ended no longer ends its refusal with two full stops
  (`… already in terminal state: Workflow completed..`), and `realm run abandon` no longer doubles
  the stop after a reason that ends with one. A reason whose last character already ends a sentence
  (`.`, `?`, `!`, `…`, or another script's sentence end such as `。`) gets no second mark. When a
  run has no recorded end reason, the refusal names its phase as worked out from the record (a run a
  guard aborted shows `aborted.`); and when an abandoned run's record carries no reason,
  `realm run abandon` leaves out its `Reason:` clause instead of printing `Reason: undefined.`. An
  error from a workflow store other than Realm's own whose last character already ends a sentence
  gets no second mark where Realm quotes it (#744).
- `realm listen` now delivers its `413` (body too large) and `408` (body too slow) replies, and each
  names its limit (`max_body_bytes`, `body_timeout_ms`). Until now it closed the connection first,
  so the sender saw only a dropped connection. Every reply sent before the body is read in full
  (`417`, `400` for a missing `Host`, `405`, `403`, `503`, `413`, `408`) now closes the connection
  after reading and discarding at most 2 seconds of what the sender is still sending, counted from
  when the reply is sent, so the sender receives it (up to `--max-concurrent` such connections at
  once; beyond that, a refused connection is closed at once, and a sender still uploading may then
  see a dropped connection instead). Before, a `405`, `403` or `503` let the sender go on uploading
  its whole body. A request sent on the same connection after a refused one is no longer handled;
  the replies to the requests before it are still sent, unless more than 32 such requests follow. A
  request sent after one that asked to close the connection is not handled either, and the reply to
  the earlier one is still sent; Node used to answer it with a bare `400` and lose that reply.
  Likewise, a request that is not valid HTTP or takes too long no longer costs the replies still
  pending before it: they are sent, in order, and the connection then closes. One exception remains:
  a request whose headers arrive later than `--body-timeout-ms`, behind a reply still pending, is
  still handled if they arrive before the connection closes, and its own reply can be lost (a later
  release fixes this). A body declared larger
  than `--max-body-bytes` is refused before any of it is read, and an HTTP/1.1
  `Expect: 100-continue` is answered only once the request passes the checks before the body. The
  headers must now arrive within `--body-timeout-ms` (until now about 90 seconds were allowed). The
  replies Node used to send itself, with no body, are now JSON like listen's others: for a request
  that is not valid HTTP or takes too long (`400`, `408`, `413`, `431`; the `408` and `431` name
  their limits), for an unknown `Expect` (`417`), and for an HTTP/1.1 request without `Host`
  (`400`). Each refusal logs a `webhook: refused` line. `--max-body-bytes`, `--body-timeout-ms` and
  `--max-concurrent` refuse a value that is not a whole number from 1 to 2147483647; until now such
  a value was taken without a word (a `--max-concurrent` that was not a number applied no limit).
  Every reply listen sends now carries its length, so a reply to an HTTP/1.0 sender that keeps its
  connection open no longer closes it (#744).
- **An agent step, then a handler step that takes its output through `input_map` and declares an
  `input_schema`, now runs (issue #688).** It was refused every time. Called by name, such a step's
  refusal tells an agent `report_to_user`, and when nothing else can run it carries the way out:
  correct the map or the schema, or, when the key the schema refuses is built from the run's params,
  start a run with params that fit. `realm workflow run` stops on it instead of asking for it again.
  A corrupted stored map now fails its step at dispatch, naming the defect.

- **A reply lists each warning once (issue #625, PR-2a).** When the last step a call ran gave the
  call's reply, that step's `warnings` were listed twice (`execute_step`) — on 0.46.0,
  `execute_step` on the step after an expired `settle_default` question listed the expiry line
  twice. The step's entry in `chained_auto_steps` still carries them.
- **`realm agent` no longer misreads another process's work (issue #625, PR-2a).** A step another
  process took between the loop's pick and its claim printed `✓ → running`.
  - It now prints `• Step '<s>' was taken by <holder> at <since>; not run here.` and continues.
  - With nothing eligible and a step in flight, the loop watches the record and re-enters on any
    change.
  - After 60 s with no change it names `realm run reclaim <id> --step <s> --force`.
  - It says "its runner likely died" only for a claim past its deadline — never for a live holder or
    an unknown-age claim.
  - `start_run`'s chained reply now reports the derived phase.
  - When the chain after an agent step reached a step whose handler or adapter is missing, the
    drive stopped there
    (`⚠ Step 'compute' (run by the engine after 'ask' finished) is blocked: handler 'missing_h' …`),
    though another agent step could still run.
  - The agent step is now said as completed, the blocked step is named once, the drive goes on with
    any ready agent step, and its stop names the blocked step and what it needs.
  - `realm workflow run` asked again, forever, for an `auto` step no typed answer can unblock (a
    failed precondition printed `✗ blocked: ` with no reason; a missing handler,
    `✗ error: Handler '<h>' is not registered`).
  - It no longer asks for such a step; when nothing else can run it stops, names the step and the
    way out, and exits 1.
  - When the chain after a step it asked for reached a step this program lacks the handler for, it
    printed `✗ error (step '<s>', run by the engine after '<asked>' finished): …`; it now says the
    step it asked for completed, and names the blocked step once.

- **A fixture that reaches a point where nothing else can run, because a step is refused before
  its claim, now fails naming the step and why (issue #625, PR-2a).** `runFixtureTests` and
  `realm workflow test` failed such a fixture with
  `Workflow stalled: exceeded maximum loop iterations` when a step's precondition failed — no step,
  no check. The fixture now fails with `Workflow stalled: nothing else can run.` and one line per
  step that cannot run, the step lines `realm workflow run` prints in the same state:
  `'compute' cannot run (precondition): Precondition failed for step 'compute'. Precondition failed: 'run.params.ok == true'. Resolved value: undefined.`
  A step that can run beside the refused one now runs first: the runner picked the refused step
  again and again, and the other step never ran. It names no command that ends the run: the run is
  in the runner's memory, out of reach of every
  `realm run` command. `realm workflow test` prints each of those lines indented four spaces under
  the fixture's `FAIL one: Workflow stalled: nothing else can run.` line. A step whose handler or
  adapter has no stand-in, on its own, still fails the fixture with the engine's own message
  (`Adapter 'orders_api' for service 'orders' is not registered. Declare this adapter under 'adapters:' in realm.yaml at your deployment root.`).
- **`realm agent` no longer calls the model again and again for an agent step whose precondition
  fails (issue #625, PR-2a).** The drive offered the step, asked the model to answer it, was refused
  before the claim, printed `✓ → running`, and went round again, without end — every pass a billed
  model call. It now never picks the step: it names it once,
  `• Step 'ask' cannot run (precondition): Precondition failed for step 'ask'. …`, and stops with
  `✗ The drive stops: nothing else can run, and 'ask' cannot run (precondition). Run <id> stays open …`,
  exit 1. The same holds for an invalid `trust` in a registered copy the loader never checked.
  `realm workflow run` no longer asks for such a step, `realm workflow test` names it instead of running to the iteration cap, and
  `start_run`, `get_run_state` and every reply that says what comes next no longer offer it. A
  `blocked` reply never prints `✓` in `realm agent`: a step another process took between the drive's
  read and the engine's is said as taken; when another process opened a gate or ended the run in
  that moment, the drive goes on as it does at any gate or end (it waits at the gate, or prints
  `Run ended in phase: <phase>`); any other prints its own hint and stops the drive. The
  drive stops on a step that cannot run only when nothing is in flight elsewhere: a step another
  program is running may give the answer a precondition reads, so the drive waits for it first.

- **A step that depends on an agent step settled by its declared default records the default
  (issue #625, PR-2a).** On 0.46.0, when answers an agent step's `output_schema` refused reached its
  `validation_exhaustion` threshold with `mode: default`, the step settled with its `default_output`
  — and a bare `auto` step after it (no `handler`, no `uses_service`) recorded, as its own output,
  the answer the schema had just refused: the chain handed it the caller's input. It now records
  its one dependency's recorded output (the default), with `output_source: 'dependency'`.

### Security

- **`@sensigo/realm-cli` `<= 0.46.0`** — one advisory,
  [GHSA-gxfq-7822-gwcj](https://github.com/sensigo-hq/realm/security/advisories/GHSA-gxfq-7822-gwcj).
  Upgrade to 0.47.0; the advisory gives the details.
- **`@modelcontextprotocol/sdk` 1.30.0 → 1.31.0** — one HIGH advisory,
  [GHSA-6qxp-vccf-f47h](https://github.com/advisories/GHSA-6qxp-vccf-f47h) / CVE-2026-104850: the
  SDK's OAuth client could send the credentials it held (stored from an earlier sign-in, or
  configured on one of its bundled providers) to an authorization server that the MCP server chose. Realm pins the SDK exactly, so `@sensigo/realm-cli` and `@sensigo/realm-mcp`
  now depend on exactly `1.31.0`. Exposure: none. Realm uses the SDK's client side only to run the
  MCP servers an agent step declares, through `Client` and `StdioClientTransport`; the OAuth client
  (`client/auth.js`, and the providers in `client/auth-extensions.js`) is loaded only by the SDK's
  HTTP client transports and their middleware, and none of the SDK modules realm imports reaches it. 1.31.0 also carries 1.30.1's server changes, and
  one of them is visible in realm: `realm serve` now answers a JSON-RPC batch of more than 100
  messages with HTTP 400. The SDK's new 4 MiB request-body limit does not apply there, because
  `realm serve` reads the body itself under its own 1 MiB limit. Nothing changes over stdio.
- **`proxy-addr` 2.0.7 → 2.0.8** — one CRITICAL advisory,
  [GHSA-jqcg-44mw-7w3h](https://github.com/advisories/GHSA-jqcg-44mw-7w3h) / CVE-2026-90711 (CVSS
  9.1): a trusted-proxy subnet written as an IPv4-mapped IPv6 address with a short prefix (such as
  `::ffff:10.0.0.0/8`), or any IPv6 subnet with zero leading bits, matched every IPv4 address, so an
  Express app using it believed any client's `X-Forwarded-For`. In-range, lockfile-only (`express`
  5.2.1 declares `^2.0.7`). The one copy comes from `@modelcontextprotocol/sdk` (a dependency of
  `@sensigo/realm-cli` and `@sensigo/realm-mcp`) through `express` 5.2.1. Exposure:
  none. Inside the SDK only its Express server (`server/express.js`), its OAuth server files
  (`server/auth/`) and its examples import `express`, and no module realm imports from the SDK
  reaches them; realm's HTTP transport is the SDK's Hono-based `StreamableHTTPServerTransport`.
  Under a module-load tracer, realm's `serve` (answering `initialize` and `tools/list`), `mcp`,
  `agent` (driven to the model call) and `listen` with the `realm agent` it spawned for a webhook
  loaded neither `express` nor `proxy-addr`, while loading the SDK's Express server alone loaded
  both. The defect also needs an application that configures a trusted-proxy subnet, and realm
  configures none. A published realm package carries no lockfile, so an existing install gets 2.0.8
  when npm next resolves its dependencies (`npm update`, or a fresh install).

---

## [0.46.0] — 2026-10-05

Nine BREAKING changes; Realm is pre-1.0, so they ship in a minor — read **Upgrading** before you
take this version. Realm no longer picks a model for you (`realm agent` and `realm listen` need
`--model`); its packages require each other at exactly one version, recognise objects made by
another copy of the same version, and refuse a store that does not say which version it belongs to;
and a guard step behind a human gate is now decided by the answer that makes it eligible. The run
record also gains the token counts each agent step's model calls reported, and the name of the
program that took each step.

#### Upgrading

**1. Name a model: `realm agent` and `realm listen` have no default model (issue #676).** Add
`--model <name>` to every `realm agent` command (except one with `--provider-module`, which refuses
`--model`) and to every `realm listen` command and script — a workflow with no agent step needs it
too. A script that matches the no-key or `--base-url` refusal exactly now sees one more sentence at
its end, and with `--provider` given and no key at all the no-key refusal is a different sentence.
Use only `openai` or `anthropic` after `--provider`, and set the key of the provider you name. A
key left empty is now treated as not set, so with an empty `OPENAI_API_KEY` beside an Anthropic key
realm now picks Anthropic.

**2. Install every realm package at one version (issue #620).** `@sensigo/realm-cli`,
`@sensigo/realm-mcp` and `@sensigo/realm-testing` now require the other realm packages at exactly
their own version (0.45.0 required `^0.45.0`). Install every realm package your project uses at one
version, for example
`npm install @sensigo/realm@0.46.0 @sensigo/realm-cli@0.46.0 --save-exact`. A project whose own
`@sensigo/realm` is newer than the version a realm package requires now gets a separate copy
instead of sharing its own.

**3. `instanceof` on a realm class answers true for an object from another copy of the same
version (issue #620).** With two copies of one version in a project, a handler's retryable
`WorkflowError` is now tried again, and a provider module that extends the other copy's
`LlmProvider` is accepted. Act only if your code relied on `instanceof` answering false for an
object from another copy of the same version.

**4. A store you hand realm must say which realm version it belongs to (issue #620).** A program
that passes a store of its own to `createRealmMcpServer`, to a published tool handler
(`@sensigo/realm-mcp/dist/tools/*.js`), to an exported engine function that takes a store
(`abandonRun`, `reclaimStep`, `executeStep`, `submitHumanResponse`, `drainFinalizers`,
`advanceRun`, `executeChain`, `getWorkflowForRun`, `readRunForFence` (and through it
`checkFenceWithReader`)) or to a reader-backed trace-buffer constructor must call
`declareReleaseLine(MyStore)` once on its store class — or `declareReleaseLine(store)` on a
plain-object store — from the `@sensigo/realm` it imports its errors from. Until it does, each of
them refuses the store with `ENGINE_RELEASE_LINE_UNDECLARED` before any work. A store that runs the
published `@sensigo/realm-testing` contracts gains the `STORE_RELEASE_LINE_TRUE` law. Who must act:
realm-cloud (its four store classes); nobody whose stores are realm's own.

**5. `realm workflow validate --strict` and `register --strict` exit 1 when your project's
`@sensigo/realm` is a different version from the command's (issue #620).** Where realm loads your
project's code, both commands now warn with `REALM_RELEASE_LINE_MISMATCH`, and `--strict` turns the
warning into a failure; on 0.45.0 both exited 0. A CI job that runs either command with `--strict` on a workflow that loads project code, and
upgrades the `realm` command before the project or the project before the command, now fails. Upgrade the project's realm packages and
the command together, or run the project's own command with `npx realm`.

**6. The fenced trace-buffer methods take a predicate, and two constructors take a run reader
(issue #616).** `appendFenced`, `deleteFenced`, `deleteAllForRunFenced` and `sealFenced` take a
`FencePredicate` where they took a guard callback; `JsonTraceBufferStore` is now
`(runsDir, runReader, lockProfile?)` and `InMemoryTraceBufferStore` is `(runReader)`, the reader
being the run store passed beside the trace buffer. An adapter for the published fenced-trace-buffer
contract supplies `fenceRuns` (and `fenceRunPark` under `fenceForm: 'injected-reader'`), and the
two `fenceForm` values are renamed. Details under Changed. Who must act: any code outside realm that
calls a fenced method, constructs either trace buffer, implements the fenced methods, or supplies
the contract's adapter — none known today.

**7. A guard is settled in the write that makes it eligible (issue #625).** A store with its own
`settleStep` passes `cascadeGuards: true` to `applySettlement`; the published `settlementContract`
fails it otherwise. Rename `resolved_gate_with_eligible_guard` to `guard_awaiting_settlement`
wherever you match run-health kinds, and update anything that matches its old sentence, the removed
`guard now eligible — converges at the next drive` hint, the last line of `realm run respond` for
an answer the gate's expiry beat (now `Not recorded: …`), or the gate lines of `realm run drain`.
An answer can now end the run in the process that answers it, so the run's cleanup steps
(finalizers) run there, with that process's handlers and credentials (#635 tracks which credentials
they should run with). A guard whose `when` or `abort_unless` cannot be evaluated now fails the run
where it used to make the write that made it eligible fail.

**8. A store must name who took each step (issue #625).** `RunStore.claimStep` takes an optional
fourth argument, `claimant`, which the store writes as the claim's `holder`, and the store stamps
`since` on every claim. A store that implements `settleStep` passes
`storeKeepsClaims: store.persistsClaims === true` to `applySettlement` and returns the `gateClaim`
it computed. The published contracts gain `CLAIM_NAMES_HOLDER`, `EVIDENCE_KEEPS_DRIVER_AND_PROOF`
and `GATE_PROOF_NEVER_GATES_THE_ANSWER`; a test file that keeps its own list of laws runs none of
them until it runs the exported lists (`RUN_STORE_FIDELITY_LAWS`, `SETTLEMENT_LAWS`,
`ARTIFACT_STORE_LAWS`, `FENCED_TRACE_BUFFER_LAWS`) and names, with a reason, each law it leaves out.
For realm-cloud, the one change this requires is that its conformance wiring run the exported lists;
declaring `persistsClaims: false` on its production stores states what they do and changes nothing
at run time.

**9. `submit_human_response` refuses a `responded_by` that 0.45.0 stored (issue #625).** The tool
now refuses, with `VALIDATION_ACTOR_INVALID` and nothing recorded, a `responded_by` that is empty or
only spaces, longer than 200 characters, or holds a control character (a newline included), and it
stores the name without spaces at either end. An agent or host that passes such a value shortens or
cleans it, or leaves `responded_by` out.

Not breaking, but worth knowing:

- `realm run inspect` prints answers, attempts and drive failures differently (an `Answer:` line
  replaces `Choice:` and the gate entry's `Output:`; a step with more than one attempt labels its
  last attempt `Diagnostics (attempt n/n):`; every drive failure is listed), so a script that
  reads its output may need updating.
- The exported unions `ErrorCode` (three new codes) and `WarningCode` (one) gain members, so an
  exhaustive `switch` over them needs the new cases.
- `REALM_OPERATOR` is read for the first time. When it is longer than 200 characters or holds a
  control character, `realm agent`, `realm run respond`, `realm run drain`, `realm workflow run`,
  `realm mcp`, `realm serve` and the `realm-mcp` bin refuse with exit code 1. A program whose name
  cannot be derived from the OS prints one line about it on stderr and runs.
- `atomicWriteFile`'s temp files have a new name.
- `LlmProvider.callStepWithMeta` may return `usage`.

### Added

- **The release mark: `brandClass`, `createRealmBrand`, `RELEASE_LINE_KEY`, `REALM_BRAND` and the
  type `RealmBrand`, exported from `@sensigo/realm`.** Realm's own packages mark every class they
  export with them, so that copies of one realm version recognise each other's objects. (Issue
  #620.)

- **Which copy an object came from: `releaseLineOf`, `declareReleaseLine`, `describeUnrecognised`,
  `assertReleaseLine`, `assertRegistryLine`, `releaseLineError`, `describeThrown`,
  `describeForeignProvider`, the text helpers they compose with (`unbrandedClause`,
  `describeUnrecognisedForContract`, `releaseLineAdvisoryMessage`), `engineReleaseLine`, and the types `Unrecognised`,
  `RealmClass` and `ReleaseLineFacts`, exported from `@sensigo/realm`**; the error codes
  `ENGINE_RELEASE_LINE_MISMATCH` and `ENGINE_RELEASE_LINE_UNDECLARED`; the warning code
  `REALM_RELEASE_LINE_MISMATCH` and the optional field `LoaderWarning.release_line` (the project's
  and the engine's version and folder, as data); in `@sensigo/realm-testing`, the
  `STORE_RELEASE_LINE_TRUE` law in each store contract and the standalone `storeReleaseLineLaw`.
  `realm agent --no-release-line-advisory` is hidden and not listed: `realm listen` passes it to the
  children it spawns. (Issue #620.)

- **`StepDiagnostics.cache`** — what a provider reported about prompt caching for an agent step's
  model calls, one entry per WIRE REQUEST, never per step: `UsageRecord[]` with the measured prompt
  size, the cache tokens read and written, and output tokens, each field present only when the
  provider actually reported it (never coerced to `0`). The requests include every schema-repair
  call realm's driver made for the step, the rejected ones too, in wire order. They are recorded on
  the agent step that made the calls and on no other step: an auto step realm runs straight after it
  in the same call carries none of them, nor the agent step's tool calls, and a failed drive's entry
  carries them only when they are not already on that step's record (or the record cannot be re-read
  to tell). The rendered line
  keeps that property per DIRECTION and per REQUEST: an unreported read prints `read not reported`,
  never `read 0`; a counter some requests reported and others did not prints its sum as a floor
  that says so and names what it counted (`read at least 512 (1 of 3 requests reported a read)`);
  and a step whose provider reported one direction only, and no read above zero, is
  `partially_observed`, not `never_engaged` — "nobody wrote to the cache" and "nobody
  said whether anything wrote to the cache" are different facts and the screen distinguishes them.
  (A read ABOVE zero is `engaged`
  whatever the write counter withheld: a read proves engagement, so that arm needs no second
  direction.) Where the whole prompt cannot be derived (Anthropic reports a three-term disjoint sum,
  so one absent term leaves no total) the line prints the uncached figure it does have, labelled. A
  prompt figure comes from the request that reported one and the label names WHICH
  (`555 prompt tokens (measured, request 2 of 2)`); when EVERY request reported one it is their
  TOTAL (`1665 prompt tokens (measured, totals across 2 requests)`) — no ratio, because there is
  nothing left unaccounted for; when only SOME did it is a FLOOR, never a total, because the silent
  requests could have billed more (`at least 1665 prompt tokens (measured, 2 of 4 requests reported
a prompt)`) — showing one request's figure while a larger sibling went unshown understated what
  the step billed. Output tokens render on the same line now too (issue #611), in the same
  single/full/floor/none forms but never labelled `measured` and never naming a request (an output
  is a distinct answer per request, not one prompt's size): `N output tokens`, `N output tokens
(totals across n requests)`, `at least N output tokens (k of n requests reported output)`, or
  `output not reported`. The cache line's `read`/`wrote` clauses gain `included in the prompt`
  (issue #600 PR 1b) — printed only when every cache token counted is provably inside the shown
  prompt figure (a FULL prompt figure; never the uncached fallback, a floor, or a one-request-of-
  many prompt figure). On a step whose
  record carries at least one wire request and no prompt for any of them, the line says
  `prompt not reported` rather than omitting the figure; with an empty request list there is no
  prompt segment, and the cache segment carries the whole fact. The character estimate beside it now
  says what it estimates (`~N tokens (estimate, step input)`): it is
  `JSON.stringify(input).length / 4` of the step's own resolved input, NOT the context window, and
  the two can differ by two orders of magnitude (11 against 1,200 in one measured run).
  `never_engaged` prints both reported zeros
  (`not engaged — read 0, wrote 0`) rather than one `0` standing for two counters. Wherever a
  counter reaches the line, a `state` or `basis` word this build does not know is named as
  unrecognised rather than printed as an ordinary fact, and a missing, `null` or non-string `basis`
  or `state` reads `no readable basis` / `no readable state` — never a quoted token the record does
  not hold; where NO counter reaches
  it, every one of those records gets the same sentence — `cache: not reported by the provider`,
  with the request count when there is one — since there is no figure for any provenance word to
  vouch for. A state word claiming nothing was observed no longer outranks counters the record
  carries. The `cache_creation` split (`ephemeral_5m_input_tokens` / `ephemeral_1h_input_tokens`)
  records which TTL bucket a write landed in; it is carried for the TTL work and is not rendered,
  because `cache_creation_input_tokens` already equals its sum. Rendered on `realm run inspect`
  alongside the existing token estimate — a real measurement beside the character-based one, both
  labelled so neither is mistaken for the other. Present when the driver supplied the step's usage —
  `realm agent` does for every model call it makes through `callStepWithMeta` — with
  `state: 'unobservable'` when the provider reported nothing observable; `usage ?? []` at that call
  site is what keeps a silent third-party provider from looking like a step that recorded nothing.
  ABSENT when nothing was recorded for the step, which happens four ways: the step made no model
  call (a handler step, or one answered at a `realm workflow run` prompt); it called a model on the
  tool-calling path, which records nothing yet (issue #610); an external agent drove it over MCP
  `execute_step`, so its model calls were never realm's to see; or the record was written by an
  earlier realm version, which did not measure usage. Absence alone therefore never proves
  that no model call happened. This measures; it places nothing on the wire and requests nothing new
  from a provider. (Issue #600.)

- **`DriveFailureRecord.usage`** — the same per-request `UsageRecord[]`, on a failed drive: what the
  provider had already billed before the drive failed. On every path that keeps one,
  the accumulator is owned by the provider's entry point, so it survives any throw below it — the
  wire failure an operator actually meets (a 500 or a timeout after one billed request) carries the
  numbers, not only realm's own typed refusals. The driver also accumulates across a step's
  schema-repair calls, and a wedge after an exhausted repair budget carries every call, its line
  reading "billed before the output was rejected". That line answers a COST question — for every
  class but `validation_rejected` its own words are "billed before the throw" — so the prompt is
  SUMMED over the requests that reported one, like the output tokens beside it, and labelled with
  its scope when more than one request was billed
  (`2500 prompt tokens (totals across 2 requests)`). A figure only some of them reported prints as a
  floor that names what it counted
  (`at least 1300 prompt tokens (1 of 2 requests reported a prompt)`,
  `at least 25 output tokens (1 of 2 requests reported output)`), and one none of them reported says
  so (`output not reported`). An empty `usage` array says only that no per-request usage was
  recorded, never that a request was billed; realm's own providers never attach one. Nothing is
  attached until a request returns, so an absent `usage` covers both a failure before any request
  left the process (`sdk_missing`) and a first request that failed on the wire (a 5xx, a timeout, a
  dropped connection) — it never proves no request was made — and a TOOL-CALLING step records
  nothing at all yet, so its `usage` is absent whatever it billed (issue #610). Cache traffic
  renders on this line too now (issue #611): `cache read R, wrote W`, in the same full/floor/none
  forms as the step line's `read`/`wrote` clauses, plus `(included in the prompt)` under the same
  truth rule; neither side present reads `cache not reported`. Rendered on `realm run inspect`'s
  "Drive failures:" block — EVERY entry the ring holds, oldest first; each entry that carries usage
  gets its own indented `usage:` line (four spaces, so N failures scan as N events) — and passed
  verbatim through `get_run_state` — an operator (or agent) staring at a failed run can now see
  that money was spent, not only that the drive failed. (Issue #600.)

- **`UsageRecord`, `CACHE_STATES`, `CACHE_BASES`, `CacheState`, `CacheBasis`, `StepCacheDetail`,
  `deriveCacheDetail`** — exported from `@sensigo/realm` (the types from
  `packages/core/src/types/run-record.ts`, the function from `engine/execution-loop.ts`, so a
  renderer can pin the sentence it prints against the classifier that produces the state).
  `CACHE_STATES` has five members: `engaged`, `never_engaged`, `write_only`, `partially_observed`
  and `unobservable`. (Issue #600.)

- **`CostView`/`CostFigure`/`AttemptView`/`StepView`/`DriveFailureCost`/`CostUnrecordedCause`,
  `COST_UNRECORDED_CAUSES`, and `composeCostView`/`composeStepViews`/`composeDriveFailureCosts`** — exported from `@sensigo/realm`
  (`engine/step-view.ts`). One composed cost view per step, derived ONCE from a run's evidence and
  its failed-drive record, so `realm run inspect` and `get_run_state` render the identical figures
  rather than each re-summing `UsageRecord[]` independently. `CostFigure` sums a counter ONLY over
  the requests that reported it (`value`/`reported`/`of`/`only_request_index?`, the last present iff
  exactly one request reported the figure). An execution entry's cost comes from `diagnostics.cache`
  alone; an entry with none is classified `tool_calling_step` (it carries tool calls) or, for an
  agent step, `not_measured_by_realm` (never asserting a model call happened); a handler step's
  entry gets neither. An entry whose `cache` exists but whose `requests` is not a list gets
  `cost_unreadable: true`. (Issue #600 PR 1b.)

- **`get_run_state` gains `include_steps: boolean`** — opt-in (default `false`; a call that does not ask
  gets nothing from this entry — it may still carry `step_claims`, from the #625 entry below), resolved through the same definition the status path already
  found, or its own `terminalOk` lookup when the status path never needed one — a lookup failure
  here is silent and never leaks into `definitionError`/`run_health`/`next_actions_status`. Asked,
  the response gains `steps: Record<string, StepView>` (absent when there is no execution evidence
  at all) and `drive_failure_costs: DriveFailureCost[]` (present iff `drive_failures` is). (Issue
  #600 PR 1b.)

- **Who took a step, and whether an answer comes from the conversation that opened the question
  (issue #625).** A step's claim now carries `holder` — the PROGRAM that took it:
  its name, how the name is known (`stated`, `ambient` for the `REALM_OPERATOR` variable, or
  `derived` from the OS user and host name) and the channel it came through (`agent`, `run`,
  `mcp-stdio`, `mcp-http`) — and `since`, when the claim was made. The evidence entries written
  where a program's code ran carry `driven_by` the same way, and a cleanup step names the program
  that ran it (`realm run respond` and `realm run drain` write their name on those entries only,
  with the channel `respond` or `drain`, never as the person who answered). The reply that opens a gate
  hands out the claim's token as `gate.claim_token` (and in both forms of the answer instruction);
  `submit_human_response` takes it back as the optional `claim_token`, and every `ok` reply carries
  `gate_claim`: `proof` (`matched`, `absent`, `mismatch`, `unverifiable` or `spent`, with a `cause`
  for the last two) and `opened_by`. The same verdict is stored on the answer's evidence entry as
  `claim_proof`. **Nothing here changes what an answer does**: the answer is decided by the gate ID
  alone, and a missing or wrong token is recorded, never refused. Beyond the guard steps the
  answer's own write now decides (see Fixed), a run still does not carry on after an answer (#625
  stays open for that). `get_run_state` gains `step_claims` (on any run with a step in progress,
  asked or not) and, under `include_steps`, `steps[].answers` and `driven_by` on each attempt;
  `realm run inspect` prints the program on the `In Progress` lines and the attempt lines and one
  `Answer:` line for each answer; `realm run respond` gains `--by <name>`, the answerer's own stated
  name; and `VALIDATION_ACTOR_INVALID` refuses a stated name (`--by`, `responded_by`, a host's
  `driver`) that is empty, and a stated name or a `REALM_OPERATOR` that is longer than 200
  characters or carries a control character, before anything starts or is recorded (no name is shown
  with spaces at either end, and realm's own commands and tools store it without them; an empty or
  blank `REALM_OPERATOR` counts as unset); a name realm derives from the OS user and host that
  breaks the same rule is not recorded, and the command says so once. The engine functions that take
  a `driver` (`executeStep`, `executeChain`, `advanceRun`, `submitHumanResponse` and
  `drainFinalizers`) throw that refusal, after the checks of the store and the registry, the same
  way they refuse a store from another realm version. New exports from `@sensigo/realm`: `composeProgramIdentity`, `boundStated`,
  `boundStatedName`, `identityRefusalLine`, `describeClaimHolder`, `judgeGateProof`,
  `composeGateClaimSentence`, the vocabularies `BY_SOURCE_CLASSES`, `ACTOR_ABSENT_CAUSES`,
  `GATE_PROOFS`, `GATE_PROOF_CAUSES` and `CLAIM_PROOF_ABSENT_CAUSES`, the name bound
  `NAME_MAX_LENGTH`, `NAME_CAP_MARKER` and `NAME_REFUSAL_REASONS`, the helpers `validateDriver`,
  `readStoredName`, `readAttributed`, `readDrivenBy`, `readGateClaimVerdict` and `isAnswerEntry`, and
  the types `Attributed`, `ActorAbsent`, `ActorAbsentCause`, `BySourceClass`,
  `ClaimHolderAbsentCause`, `ClaimProofAbsentCause`, `GateProof`, `GateProofCause`,
  `GateClaimVerdict`, `ProgramIdentityFacts` and `AnswerView`. `@sensigo/realm-testing` gains the
  laws `CLAIM_NAMES_HOLDER`, `EVIDENCE_KEEPS_DRIVER_AND_PROOF` and
  `GATE_PROOF_NEVER_GATES_THE_ANSWER`, and the lists `RUN_STORE_FIDELITY_LAWS`, `SETTLEMENT_LAWS`,
  `ARTIFACT_STORE_LAWS` and `FENCED_TRACE_BUFFER_LAWS`.

- **New exports on the published `@sensigo/realm-mcp/dist/tools/*.js` subpath.**
  `assert-tool-stores.js`: `assertToolStores` (the release-line check every tool handler runs
  first on the stores it is handed), `isReleaseLineRefusal`, `markServedByTool`, `registryRole` and
  the type `ToolStores` (issue #620). `submit-human-response.js`: `submitHumanResponseArgsSchema`
  and `unknownKeyWarnings` (issue #625).

- **`realm listen --provider` and `--model`.** Each is passed to every `realm agent` it starts;
  `--model` is required. (Issue #676.)

- **`LlmProvider.explainFailure`, optional, and the model-not-found sentence.** A provider may return
  one plain sentence for an error it recognises; `realm agent` prints it on its own line under the
  failure line, and ignores a throw or an empty answer. The Anthropic provider explains a 404 for a
  model it does not offer: `Anthropic offers no model named <id> to this API key. Check the name
given to --model; …`. (Issue #676.)

- **`stopped_step` on a reply.** On a non-`ok` reply that a step's own call produced
  (`executeChain`, and MCP `execute_step` and `start_run`), the step the call stopped at. It differs
  from `command` when the engine ran that step after the one the call named; after `start_run`,
  whose `command` is the tool's name, it names the `auto` step that stopped the call. Absent on `ok`
  replies and on errors of the chain itself. (Issue #676.)

### Changed

- **BREAKING —** **Realm has no default model (issue #676).** `realm agent` with a built-in
  provider, and `realm listen`, refuse to start without `--model`; the message names the provider —
  for `realm agent` the one realm picked and why, for `realm listen` the one given with
  `--provider`, or how each run will pick — and where the models are listed. A `--model` that is
  empty or holds only spaces counts as missing. A workflow with no agent step also needs
  `--model`: both commands check their flags before they read the workflow. `--provider` refuses a
  word other than `openai` or `anthropic` (it took any other word as Anthropic).
  `realm agent --provider X` refuses to start when X's API key is not set (it created the run, and
  the first model call failed). Each refusal of the API keys, `--base-url` and `--model` ends
  `Nothing was started.` with `--workflow` or `If run <id> exists, it was not changed.` with
  `--run-id`. With no API key at all and `--provider` given, the no-key refusal names that
  provider's key. An API key that is empty or holds only spaces counts as not set, for choosing the
  provider as for the messages. The continue command printed for a step blocked by a missing handler
  or adapter repeats the flags the drive was started with (the model flags, `--extensions-module`,
  `--project`, `--schema-retries` when it is not 2, `--llm-timeout` and `--mint-writer-nonce`);
  `realm run resume` and the dev-run detach map print
  `--provider <provider> --model <model>` for you to fill in; resume adds a line naming the other
  flags to add and where `realm run inspect` shows the extension module the run loaded, and the
  detach map repeats the `--extensions-module`, `--project` and `--mint-writer-nonce` the dev run
  was given. The old defaults were `gpt-4o` and `claude-sonnet-4-5`; Anthropic retires
  `claude-sonnet-4-5` on 2026-11-30, and a new API key already gets 404 for it. See **Upgrading** 1.

- **BREAKING —** **Realm's packages require each other at exactly the same version.**
  `@sensigo/realm-cli`, `@sensigo/realm-mcp` and `@sensigo/realm-testing` now depend on the other
  realm packages at exactly their own version (it was `^` of it), so npm never combines realm
  packages from different releases. Install every realm package your project uses at one version,
  for example `npm install @sensigo/realm@<v> @sensigo/realm-cli@<v> --save-exact`. A project whose
  own `@sensigo/realm` is newer than the version a realm package requires now gets a separate copy
  instead of sharing its own. See **Upgrading** 2. (Issue #620.)

- **BREAKING —** **`instanceof` on every class a realm package exports also answers true for an
  object made by another copy of the same realm version** (the same `VERSION` string), user
  subclasses included. Objects from any other version, even one patch apart, are not recognised.
  With two copies of one version in a project, a handler's retryable `WorkflowError` is now tried
  again instead of being replaced by `ENGINE_HANDLER_FAILED`, and a provider module extending the
  other copy's `LlmProvider` is accepted by `realm agent --provider-module`. Act only if your code
  relied on `instanceof` answering false for an object from another copy of the same version.
  See **Upgrading** 3. (Issue #620.)

- **BREAKING —** **Every store realm runs against must carry its release line (issue #620).**
  `createRealmMcpServer`, every published tool handler (`@sensigo/realm-mcp/dist/tools/*.js`), the
  exported engine functions that take a store (`abandonRun`, `reclaimStep`, `executeStep`,
  `submitHumanResponse`, `drainFinalizers`, `advanceRun`, `executeChain`, `getWorkflowForRun`,
  `readRunForFence` (and through it `checkFenceWithReader`)) and the two reader-backed trace-buffer
  constructors refuse a store that declares no line (`ENGINE_RELEASE_LINE_UNDECLARED`) or another
  version's (`ENGINE_RELEASE_LINE_MISMATCH`), before any work. A host's own store class calls
  `declareReleaseLine(MyStore)` once, from the `@sensigo/realm` it imports its errors from; a
  plain-object store calls `declareReleaseLine(store)`. `createRealmMcpServer` refuses a
  static registry from another version at construction; the engine and the tool handlers refuse one
  where they resolve it. Who must act: a program that hands realm a store of
  its own (realm-cloud's four store classes); nobody whose stores are realm's own. See **Upgrading** 4.

- **BREAKING —** **`realm workflow validate --strict` and `realm workflow register --strict` fail
  when your project's `@sensigo/realm` is a different version from the command's (issue #620).** Where
  realm loads your project's code, both commands print a `REALM_RELEASE_LINE_MISMATCH` warning
  naming the two versions and folders when the `@sensigo/realm` nearest that code is not the one
  the command runs, and `--strict` turns that warning into a failure: `validate --strict` prints
  `Valid: <id> v<n> (<k> steps) — 1 warning; failing due to --strict` and exits 1, and
  `register --strict` prints
  `Error: '<id>' v<n> has 1 warning; refusing to register due to --strict` and exits 1. On
  0.45.0 both exited 0. See **Upgrading** 5.

- **BREAKING —** **Every fenced trace-buffer operation takes its check as DATA, not a callback.**
  `TraceBufferStore.appendFenced` / `deleteFenced` / `deleteAllForRunFenced` / `sealFenced` take a
  `FencePredicate` — evaluated by the store itself, with the new `evaluateFence`, against the run it
  reads inside its own critical section — where they took `guard: () => Promise<void>` before. A
  predicate never names its target: the run is the method's `runId`, and the two step members are
  evaluated against the method's `stepId`, so `deleteAllForRunFenced` takes only a
  `RunScopedFencePredicate`. A value that is not a predicate — the old guard callback, say — or a
  member with a field it does not have (a `step_id`, for instance) or with a missing or wrongly
  typed field is refused with `ENGINE_INTERNAL` as the method's first act, before any lock, scan,
  read or write, and so is a step member given no step (passed to the run-wide method from
  JavaScript, say). `JsonTraceBufferStore`'s constructor is now
  `(runsDir, runReader, lockProfile?)` — it was `(runsDir, lockProfile?)` — and
  `InMemoryTraceBufferStore`'s is now `(runReader)`, where it took no argument: on both, the run
  reader — the run store the fenced writes are checked against — is REQUIRED. It must read the same
  runs as the run store passed beside the trace buffer (`createRealmMcpServer`'s `runStore`, the
  engine's `store`): the fence reads the trace buffer's own reader, never that other store. A
  construction without a reader fails: a compile error for TypeScript, `ENGINE_INTERNAL` at
  construction for JavaScript, whether the reader is missing or something with no `get` method (the
  previous release's lock profile, say) sits in its place. The published `@sensigo/realm-testing`
  fenced-trace-buffer contract's adapter changed to match: it gains a REQUIRED
  `fenceRuns: FenceRunControl` (`put`/`remove`/`readCount`) — the run source the contract creates,
  changes and removes runs through (`createFenceRunSource()`'s `control`; the store under test is
  constructed over the same source's `reader`) — and an adapter whose store reads the run through an
  injected reader additionally supplies `fenceRunPark: FenceRunPark` (`parkNextRead`/`failNextRead`)
  under `fenceForm: 'injected-reader'`, renamed from `'guard-in-cs'`. A store that reads the run
  inside its own database transaction (e.g. a future SQLite store) declares
  `fenceForm: 'in-transaction'`, renamed from `'native-predicate'` (which meant a transaction-scoped
  SQL predicate: such a store now evaluates the fence with `evaluateFence` on the run it reads in
  that transaction, never a SQL translation), and supplies no park. The adapter is now a union
  `type` where it was an `interface`, so an `interface` that `extends` it no longer compiles, and
  `FencedTraceBufferLaw` gains `'FENCE_DATA'`. Behaviour on realm's own stores is UNCHANGED for a
  store built with its run reader, in a process that loads one copy of `@sensigo/realm`: every
  refusal keeps the exact code, message, details, `retryable` and `agentAction` its old guard threw.
  With copies of different versions, gc, purge and reclaim still classify a fence refusal in the
  wrong copy and fail closed (for two copies of one version, see the `realm run gc` entry under
  Fixed).
  New `@sensigo/realm` exports: `FencePredicate`, `FencePredicateKind`, `StepScopedFencePredicate`,
  `RunScopedFencePredicate`, `FenceRunReader`, `StepEligibilityState`, `StepMembershipState`,
  `FENCE_PREDICATE_KINDS`, `FENCE_REQUIRES_RUN`, `FENCE_TARGETS_STEP`, `isStepScopedFence`,
  `assertFencePredicate`, `evaluateFence`, `readRunForFence`, `checkFenceWithReader`,
  `isFenceRunReader`, `fenceReaderMissingError`, `stepStateOf`, `stepNotEligibleError`,
  `runNotFoundError`, `ReclaimVersionChanged`. New `@sensigo/realm-testing` exports:
  `createFenceRunSource`, `fenceTestRun`, and the types `FenceRunSource`, `FenceRunControl`,
  `FenceRunPark`, `ParkedRead`. Who must act: any code outside realm that calls a fenced method,
  constructs `JsonTraceBufferStore` or `InMemoryTraceBufferStore`, passes a trace buffer that
  declares the fenced methods beside a run store, implements the fenced methods on its own
  `TraceBufferStore`, or supplies the published contract's adapter — none known today (neither
  realm-cloud nor bradley-max does any of these). This is #616 PR-0; the SQLite store landing on top
  of it is why the check had to become data — a database transaction cannot wait on an arbitrary
  callback. See **Upgrading** 6. (Issue #616.)

- **BREAKING —** **A guard step is settled by the write that makes it eligible (issue #625).** The
  fix below changes nine things a consumer can see:
  - (a) **Store implementers.** A store that declares `settleStep` must settle guards in the same
    write: its `settleStep` passes the new option `cascadeGuards: true` to `applySettlement`
    (options are now `{ now?, cascadeGuards?, storeKeepsClaims? }`; `storeKeepsClaims` is the
    holder-slice change described below), which then settles every guard the applied change
    makes eligible, and any guard those make eligible, on the record it returns, and lists them in
    the result's new `guards`. `JsonFileStore` and realm-testing's `InMemoryStore` do. The published
    contract (`settlementContract`) gains two laws, `GUARD_CASCADE_ONE_WRITE` and
    `GUARD_CASCADE_TOTAL`; `GUARD_WAITS_ON_OPEN_GATE` case 2 is restated (the write that answers the
    gate already returns the guard settled; a caller's own `settle_guard` with the same outcome is
    the existing `already_settled` no-op); `CWFS_FIRES_PER_ARM`'s guard leg now expects the failing
    step's own write to return the mixed-complete seal; and `TRANSFORM_FIDELITY` (with
    `TERMINAL_GATE_EXCLUSION`, which shares its fixture) now runs the transform with the option
    against a fixture that has a guard. A store that calls `applySettlement` without the option
    fails the contract. A store without `settleStep` is unchanged: two writes, as before.
  - (b) **The hint "guard now eligible — converges at the next drive" is removed** from the
    `warnings` of an answer's reply. The reply's `guards` field says what the guard did.
  - (c) **The run-health kind `resolved_gate_with_eligible_guard` is renamed
    `guard_awaiting_settlement`**, and its sentence is now
    `guard '<step>' is eligible and has not been settled`. It fires on runs that never had a gate,
    so the old name was wrong. Anything that matches the old kind or the old sentence must be
    updated.
  - (d) **Replies gain `guards`, `ended_by` and `answer_recorded`.** `guards: [{ step, outcome }]`
    is on every reply whose write settled guards (`outcome` is `pass`, `abort` or
    `resolution_error`). `ended_by: { arm, step, reason? }` is added when one of them ended the
    run; `status` stays `ok` for an applied answer, and `context_hint` is the guard's sentence. An
    answer that arrives after the gate's time is up carries `answer_recorded: false`, and, when
    that answer carried out the expiry, a `context_hint` that is the expiry's sentence, followed by
    the guard's when a guard ended the run. `realm run respond` prints what the guards did before its last line. For an
    answer the expiry beat, the last line is now
    `Not recorded: <run> | gate settled by timeout with choice '<c>' | state '<phase>'`; it used to
    be `Responded: …` when the late choice matched the expiry's, and the refusal sentence when it
    did not. Its exit code follows the reply (0 for an applied answer even when the run it ended
    is aborted, 0 for a late answer whose choice matched the expiry's, 1 for a refused one).
    `realm run drain <run> --expired`
    names the choice it would enact and predicts what a guard behind the gate would do: where it
    printed `would enact settle_default on --force.` it now prints
    `would enact settle_default 'hold'; guard 'check' would pass on --force.` With `--force`, where
    it printed `✓ gate enacted (settle_default).` it now prints
    `✓ gate enacted (settle_default 'hold').`, followed by what the guard did. Scripts that match
    either line, or the last line of `respond`, must be updated.
  - (e) **A guard-caused ending after an answer now seals the run in the answering process**, so
    the run's cleanup steps (finalizers) run there, with that process's handlers and credentials:
    an approval can now complete the run in the answerer's process. Before, such a run never
    ended at all (#635 tracks which credentials cleanup steps should run with).
  - (f) **New exports from `@sensigo/realm`:** `advanceRun` (the chain's tail: settle eligible
    guards, then run the next automatic step — `executeChain` is its only caller in realm),
    `describeAnswerEnding`, `lateAnswerOutcome`, `guardEndingOf`, `describeGuardEndingLines`,
    `describeGuardLines`, `describeEndedBy`, `guardPassedLine`, and the types `AdvanceRunState` and
    `GuardEnding`. `ResponseEnvelope` gains the three fields in (d); the `settle_guard`
    member of `SettlementDelta` (`SettleGuardDelta`, not exported by name) gains an optional
    `cause` on its `resolutionError`.
  - (g) **A failed step's own write settles a guard it leaves eligible.** On earlier versions the
    failing call settled no guard. The failed step's reply keeps its status and errors and adds
    `guards`, and `ended_by` when the guard ended the run.
  - (h) **A guard whose `when` or `abort_unless` cannot be evaluated is settled as a resolution
    error.** Before, the write that made such a guard eligible failed: a guard with `when: 42`
    made the gate in front of it unanswerable (`Failed to persist gate response`). Now the answer
    is recorded and the run fails with
    `Guard step '<step>' failed: its 'when' could not be evaluated: <message>`.
  - (i) **`realm run drain` gives different advice for a run that is waiting at a gate.** It
    printed `Answer its gate first: realm run respond …; then realm run abandon <run>.` An answer
    can end the run: it completes the workflow when the gate was the last open step, and a guard
    behind the gate is now settled by the answer's write. `realm run abandon` refuses a run that
    has ended. It now prints
    `To end the run, answer its gate first: realm run respond <run> --gate <gate> --choice <…>.`
    `The answer can end the run by itself. If the run is still open after it: realm run abandon <run>.`
    For a gate whose time limit has passed and that declares `on_expiry`, drained without
    `--expired`, it prints
    `Its gate expired <age> ago. To see what the expiry will do: realm run drain <run> --expired;`
    `add --force to carry it out.` Scripts that match the old line must be updated.

  See **Upgrading** 7.

- **BREAKING —** **Store implementers: the published conformance contracts gained laws, and two
  store methods gained a contract (issue #625).** `RunStore.claimStep` takes an
  optional fourth argument, `claimant`, and a store must write it as the claim's `holder` and stamp
  `since` on every claim it makes. A store that implements `settleStep` must return the `gateClaim`
  that `applySettlement` computed, and must pass `storeKeepsClaims: store.persistsClaims === true`
  to it. `runStoreFidelityContract` gains `CLAIM_NAMES_HOLDER` (skipped, by name, for a store that
  does not declare `persistsClaims`) and `EVIDENCE_KEEPS_DRIVER_AND_PROOF` (always on: a store that
  drops `driven_by` or `claim_proof` fails it); `settlementContract` gains
  `GATE_PROOF_NEVER_GATES_THE_ANSWER`. A test file that keeps its own list of laws runs no new law
  until it runs the exported list (`RUN_STORE_FIDELITY_LAWS`, `SETTLEMENT_LAWS`,
  `ARTIFACT_STORE_LAWS`, `FENCED_TRACE_BUFFER_LAWS`) and names, with a reason, each law it leaves
  out. For realm-cloud this release requires one change: have its conformance wiring run the
  exported lists. Declaring `persistsClaims: false` on its production stores, the documented rule
  for a store that keeps no claims, is a tidy-up that changes nothing at run time: every answer
  there reads `unverifiable` with the cause `store_keeps_no_claims` either way. See **Upgrading** 8.

- **BREAKING —** **`submit_human_response` names the arguments it does not take, and bounds
  `responded_by` (issue #625).** An
  unknown argument used to be dropped without a word, so a misnamed `claimToken` read as an answer
  with no token. It is now named in `warnings`, with the nearest argument it has when there is one.
  `responded_by` is held to the bound `realm run respond --by` has — at most 200 characters, no
  control characters, not empty — and an answer that breaks it is refused with
  `VALIDATION_ACTOR_INVALID` and not recorded (0.45.0 stored any string; `handleSubmitHumanResponse`
  throws the refusal). A name that passes is stored without spaces at either end. The other eight
  tools (every tool but `create_workflow`, which already names them) still drop unknown arguments
  without saying so (#438). See **Upgrading** 9.

- **Realm objects do not cross versions, and realm now says so.** A `WorkflowError` your handlers or
  adapters throw is not recognised — its step fails after one attempt, without that error's own code
  and retry setting: from a copy that carries the release mark as `ENGINE_RELEASE_LINE_MISMATCH`,
  whose message names both versions and both folders; from an older copy with no mark as
  `ENGINE_HANDLER_FAILED` or `ENGINE_ADAPTER_FAILED` with a note saying so. The
  `ENGINE_RELEASE_LINE_MISMATCH` message replaces `ENGINE_HANDLER_FAILED`, `ENGINE_ADAPTER_FAILED`
  and `ENGINE_INTERNAL` "Dispatcher failed" for an error from a marked copy of another version. A
  handler, adapter or dispatcher that throws a value that cannot be printed no longer breaks the
  step's catch. The provider gate's message for a provider from another version names both
  realm-cli copies. Where project code loads, realm warns (`REALM_RELEASE_LINE_MISMATCH`) when the
  project's `@sensigo/realm` is not the running one. `realm serve` and `realm mcp` print a
  construction refusal on one line and exit 1, before `serve` listens; when the refusal is about a
  store from another realm version, the line says the command's own packages disagree and how to
  reinstall it. `serve` also logs a request's error to stderr. A registry from another version
  that a server's registry provider returned is refused in the reply of the tool that resolved it,
  naming that tool. `realm listen` passes a hidden flag to the children it spawns. (Issue #620.)

- **`atomicWriteFile`'s temp file is now `<path>.<pid>.<8 random hex>.tmp`, created exclusively.**
  Nothing to do unless you match temp files by the old `<pid>.<n>.tmp` form. (Issue #620.)

- **`LlmProvider.callStepWithMeta`'s return type widens to `{ output, meta?, usage? }`** — `usage`
  a sibling of `meta`, never nested inside it. `LlmProvider` is a published type
  (`agent/index.ts`); a third-party override returning the narrower `{ output, meta? }` still
  type-checks (additive), but this is a public-surface change. The base default implementation is
  unchanged: a provider that does not override `callStepWithMeta` keeps inheriting `{ output }`,
  `usage: undefined`, by construction. `UsageRecord`'s fields carry ENGINE semantics, not either
  provider's field names: `prompt_tokens` is the WHOLE prompt and `uncached_input_tokens` the part
  of it not served from cache. The two providers' own "input tokens" mean different things
  (Anthropic's `input_tokens` leaves out the tokens read from or written to the cache; OpenAI's
  `prompt_tokens` is the whole prompt) — an author of a third-party provider module who maps by
  field name rather than by meaning will report a wrong number about money, so map onto the
  documented meaning (`run-record.ts`'s `UsageRecord` doc states it, with the provider citations).
  (Issue #600.)

- **A step declaring no `structured_output` now reports what its model calls cost.** Previously such
  a step's model call went through `callStep` directly, discarding the response; it now goes through
  `callStepWithMeta` (the same request, byte-for-byte), so `realm agent` records
  `StepDiagnostics.cache` for every model call it makes that way, not only on steps declaring
  `structured_output`. A tool-calling step still records none (issue #610). (Issue #600.)

- **`realm run inspect`'s "Drive failures:" block now renders EVERY entry the ring holds**, oldest
  first — it rendered only the last one before. The rolled `N total since …` line now comes after
  every entry (and the usage line of each entry that has one). (Issue #600 PR 1b.)

- **A resumed step now shows every attempt.** Multi-attempt rendering is keyed on the number of
  EXECUTION evidence entries alone — the `attempt` field is no longer consulted. Before this, a
  resumed agent step (two execution entries, no `attempt` field at all) fell to the single-entry
  branch and rendered only its FAILED first entry; the success was invisible. Each earlier attempt's
  cost (or the reason it has none) now gets its own `attempt i/n: …` line, and the last attempt's
  cost is LABELLED `Diagnostics (attempt n/n): …` rather than a bare, unlabelled `Diagnostics:` —
  which a fresh operator walk read as the step's WHOLE cost. There is deliberately no total across a
  step's attempts (a token sum over a cold write, a warm read and a retry answers no question
  without a price; that is issue #600 PR 2's job). (Issue #600 PR 1b.)

- **From this release on, realm's source reports a development version between releases.** The
  release script moves the source to the next patch with `-dev.0` right after tagging (after
  0.46.0, `0.46.1-dev.0`), so a build from `main` between releases reports a development version.
  Only the tagged release commit and the published packages carry a release version. A project that
  runs realm from its source, for example through `file:` dependencies, sees the development
  version. (Issue #620.)

- **`realm run inspect` prints every answer of a step.** A step with a gate and one execution entry
  — the common shape — showed no answer at all; the choice was only in the run's record. It now
  prints one `Answer:` line for each answer: the choice, who answered (the name the caller gave,
  labelled as not verified, or `(not stated)`; an answer the gate's expiry wrote with its default choice reads `settled by the gate's expiry (no one answered)`; an `on_expiry: abort` expiry is not an answer and prints none), and the proof in words. On every
  layout an answer prints as the question its person read (`Message:`, when the gate has one)
  and then its `Answer:` line, so the choice prints once: the `Choice:` line and the gate entry's
  own `Output:` line (the step's output plus the choice) are gone. The question is printed as a
  quoted string, so a newline or control character in it stays on one line. An
  `on_expiry: abort` expiry's entry prints no lines at all (the run's `Cause:` line and the step's
  `Skipped:` line say what it did).

- **The protocol text tells a model to copy the answer call.** Rule 2 and the per-step gate text of
  `get_workflow_protocol` now say to copy the call in `next_actions[0].instruction.call_with` and
  fill in the choice, instead of naming the tool and its arguments. `call_with` carries the
  `claim_token`.

- **The npm page of every realm package links to https://realmengine.dev**, where it linked to the
  GitHub README, and `@sensigo/realm-mcp`'s description no longer names a tool count or transports
  (it said `exposes 7 tools for AI agent connections over stdio or HTTP`).

### Fixed

- **A tool-using step on a Claude model that thinks by default (Claude Sonnet 5.5) no longer fails
  with a 400 about a thinking block's signature** when it runs out of tool calls or corrections, or
  when strict tool arguments are dropped after the provider refuses them. Realm now leaves out of
  what it sends the thinking of the earlier turns made under a different list of tools; every other
  request is unchanged. (#677)

- **When a step the engine runs after the one a call named stops the call, it is that step that is
  named.** Before, the line named the step the call started from: a handler that threw in `file`
  after the agent step `classify` printed `✗ Step 'classify' failed: …`, and a later step blocked on
  a missing handler printed `⚠ Step 'classify' is blocked: the missing handler …`. Now `realm agent`
  prints `✗ Step 'file' (run by the engine after 'classify' finished) failed: …` and
  `⚠ Step 'publish' (run by the engine after 'classify' finished) is blocked: handler 'publish_answer' …`,
  `realm workflow run` prints `✗ error (step 'file', run by the engine after 'classify' finished): …`, the
  drive-failure record and `drive_failing` name the step that was refused, and a schema-repair count
  is no longer added to a later step's line. MCP `execute_step` no longer writes a failed-attempt
  record under the step it was called for when a later step refused its input: that step's
  submission had been accepted. (Issue #676.)

- **With two copies of one realm version in a process, `realm run gc`, `purge` and `reclaim`
  classify the other copy's refusals correctly.** Before: gc reaped no orphaned trace file
  (`Run not found`), purge filed a resumed run under `failed` instead of `blocked`, and reclaim
  stopped instead of skipping the step. Three more cases of the same kind now work: `realm workflow
test` tries a project handler's retryable `WorkflowError` again instead of failing the fixture
  after one attempt; the store checks of `@sensigo/realm-testing` pass against a store built with
  the project's copy of `@sensigo/realm`; and an engine given a store built with another copy tries
  a cleanup step's write again when the store answers that the run is busy, instead of leaving the
  cleanup step pending. (Issue #620.)

- **Two copies of realm writing one file at the same time no longer collide, whatever their
  versions.** The two writers picked one temp file name, so a write was rejected (`ENOENT`) or the
  file was left torn. (Issue #620.)

- **An auto step that `realm agent` runs straight after an agent step no longer records that agent
  step's tool calls as its own.** `executeChain` handed the driven step's call metadata to every
  auto step it chained after it, so each one's evidence carried a copy of the agent step's
  `tool_calls`, and `realm run inspect` listed them under the auto step too. This dates from the
  first release. Evidence written before this fix keeps the copies, so a tool-call count taken from
  the evidence of those runs overcounts; the agent step's own entry was always right. The same leak
  also copied the agent step's model-call usage; that half never shipped (see
  `StepDiagnostics.cache` above).

- **A guard step behind a human gate is now decided when the gate is answered.** Nothing ever ran
  such a guard. An MCP client that called it was refused as not eligible, and the answer's reply
  offered no step (`0 step(s) now available`); `realm agent --run-id` exited 1 with the run still
  `running`; and `realm workflow run` stalled. The write that records the answer now also settles
  every guard the answer makes eligible, in that one write, so a crash cannot leave a run answered
  with its guard undecided. The same holds for a gate that expires to its default choice and for a
  step that finishes. This happens only through a store's own `settleStep`, which realm's own
  stores have; on a store without one, those writes settle no guard, as before. Not covered: an
  automatic (non-guard) step after a gate still waits for a driver's call, and a guard that is
  already eligible when a run is created or resumed is decided only by the run's next such write
  (#625 stays open for both).

### Security

- **`ip-address` 10.4.0 → 10.7.3** (Dependabot #621) — four MODERATE advisories against the installed
  10.4.0: [GHSA-2vr4-cq9g-pvrc](https://github.com/advisories/GHSA-2vr4-cq9g-pvrc) / CVE-2026-101910
  (no classifier recognises the NAT64 local-use range `64:ff9b:1::/48`; ≤ 10.5.0),
  [GHSA-rpw4-54j3-4h4q](https://github.com/advisories/GHSA-rpw4-54j3-4h4q) / CVE-2026-101913
  (`Address6.isLinkLocal()` checks `fe80::/64` instead of `fe80::/10`; ≤ 10.5.0),
  [GHSA-h3mg-xc3c-68pw](https://github.com/advisories/GHSA-h3mg-xc3c-68pw) / CVE-2026-101911 (an
  `Address6` parse of a long string can stall or crash the process; ≤ 10.7.0) and
  [GHSA-j6r3-76f7-8jcv](https://github.com/advisories/GHSA-j6r3-76f7-8jcv) / CVE-2026-101912
  (`isInSubnet()` compares addresses of different families; ≤ 10.7.0). In-range, lockfile-only. The
  one copy comes from `@modelcontextprotocol/sdk` (exactly `1.30.0`, a dependency of
  `@sensigo/realm-cli` and `@sensigo/realm-mcp`) through `express-rate-limit` 8.5.2. Exposure:
  none. Inside the SDK only its OAuth server handlers
  (`server/auth/handlers/{authorize,register,revoke,token}.js`) import `express-rate-limit`, and no
  module realm imports from the SDK reaches them: loading every built realm entry point (the core
  library, the realm-mcp server and its tool modules, the CLI's command registry, `serve`, `mcp` and
  the agent's MCP client) loaded neither `express-rate-limit` nor `ip-address`, while loading the
  SDK's token handler alone loaded both. This corrects the v0.34.0 entry, which said realm's `serve`
  used the rate limiter. A published realm package carries no lockfile, so an existing install
  gets 10.7.3 when npm next resolves its dependencies (`npm update`, or a fresh install).

- **`fast-uri` 3.1.7 → 3.1.8** (Dependabot #666) — one MODERATE advisory,
  [GHSA-hrr3-gc8f-f4qj](https://github.com/advisories/GHSA-hrr3-gc8f-f4qj) / CVE-2026-86472 (CVSS
  4.8): fast-uri lowercased a host before it percent-decoded it, so for a scheme-relative reference
  `parse("//%41.com").host` was `A.com` and `equal("//%41.com", "//a.com")` was false. In-range,
  lockfile-only (ajv declares `^3.0.1`); the one copy is used by `@sensigo/realm`'s own ajv and by
  the SDK's ajv and ajv-formats. Exposure: realm reaches the affected functions — ajv calls
  fast-uri's `parse`, `serialize` and `resolve` whenever it compiles a schema — but uses the result
  only as the key under which ajv finds a schema it already holds. Realm gives ajv no `loadSchema`,
  so no schema is fetched, and nothing in realm or ajv compares a parsed host with an allow- or
  deny-list. Run through ajv 8.20.0 built as realm builds it, the advisory's case changed only
  whether a `$ref` resolved: with 3.1.7, `$ref: //%41.com/s` beside a schema whose `$id` is
  `//a.com/s` was refused (`MissingRefError`); with 3.1.8 it resolves. The defect could refuse a
  schema; it could not let a value through. As above, an existing install gets 3.1.8 when npm next
  resolves its dependencies.

---

## [0.45.0] — 2026-09-19

Five BREAKING changes — one compile-time, four at runtime. Realm is pre-1.0, so breaking changes
ship in a minor; read **Upgrading** before you take this version. The runtime four matter most if
you script realm or drive it from an agent: `realm run drain --force` now exits 1 where it exited
0; abandoning a run releases its claims, and abandons a phantom-gate run it used to refuse;
`handleListWorkflows` resolves an error object where it used to reject; and the `list_workflows`
MCP envelope changed shape.

The release closes a disposal dead end, in two halves. The first is a class of refusals that were
telling operators the wrong thing: a run whose registered workflow copy could not be read got one
sentence — "register it again from its path" — whether the copy was missing, permission-denied, a
directory, empty, corrupt, or a legacy record, and whether or not there was any file left to
register. Two of those shapes printed no sentence at all: `realm workflow list` crashed with a
stack trace on a `null`-root entry and on an unreadable registry directory, and a `chmod 000` copy
escaped as a bare `EACCES: permission denied` with no code and no remedy.

The second half is the disposal path those refusals dead-ended into. Abandoning a run now releases
every claim it held, so a dead run stops blocking `realm run purge`. `realm run drain` exits 1 and
names a per-finalizer escape instead of reporting a drain that did not happen, and its dry run
predicts what `--force` will do to each pending finalizer. Six sentences on `purge`, `drain` and
`abandon` that named a command, a phase or a tool that did not apply were executed against the
shipped CLI and corrected. And a run created by `on_terminal_match: 'rerun'` records which run it
superseded.

#### Upgrading

**1. `getWorkflowForRun`'s `run` parameter is now a full `RunRecord`, and `opts.verb` is required.**
`run` was `Pick<RunRecord, 'workflow_id'>`; the function now reads `terminal_state` and
`pending_gate` to compose its remedy (a terminal run is told there is nothing to retry; a
gate-waiting run is told which gate to answer). Every in-repo caller already passed a full run
record, so this is compile-time only:

```ts
// before
await getWorkflowForRun(store, { workflow_id: run.workflow_id }, { retryVerb: 'retry' });
// after
await getWorkflowForRun(store, run, { retryVerb: 'retry', verb: 'retry' });
```

`verb` (the bare imperative for the terminal sentence) is required beside `retryVerb`;
`terminalOk: true` is optional and belongs at the call sites whose happy path IS a terminal run.

**2. `handleListWorkflows` resolves where it used to reject, and its return type is a union.**
A registry directory realm cannot read used to throw out of the call; it now resolves
`{ status: 'error', workflows: [], … }`. **A caller's `try`/`catch` no longer fires, and it reads
an empty, healthy-looking list for a registry that could not be read.** Branch on `status` before
trusting `workflows`. The return type also widened from `Promise<{ workflows; hint }>` to
`Promise<ListWorkflowsResult>`, but note that the compiler will not find this for you: both arms
carry `workflows` and `hint`, so existing reads still typecheck. Reachable through the published
`@sensigo/realm-mcp/dist/tools/*.js` subpath, for anyone importing the tool handler directly rather
than going through the MCP server.

**3. `realm run drain --force` exits 1 when anything is left pending.** It previously printed
`Drained run '<id>'.` and exited 0 even when no finalizer actually ran. It now prints what remains
and the `--void` command for each, and exits 1. A dry run still exits 0, and a drain that runs
everything still exits 0. **If you call `realm run drain --force` from CI or a script, a
left-pending run will now fail the step.** That is the intended signal — the previous exit 0 was
reporting a drain that had not happened — but it will change the colour of an existing job.

**4. Abandoning a run releases every claim it held, and its recorded reason changed.** `abandonRun`
now writes `in_progress_steps: []` and `claims: {}` in the seal. A dead run therefore stops
blocking `realm run purge`, which means **purge may delete an abandoned run's artifacts sooner than
before** — if you relied on a stuck claim to keep artifacts around, it will not any more. The
default reason also changed from `Abandoned via abandon_run` to `Abandoned`: the CLI now records
`Abandoned via realm run abandon` and the MCP tool still records `Abandoned via abandon_run`, so a
matcher on the literal `terminal_reason` string needs updating. Finally, the gate refusal is keyed
on `pending_gate` alone rather than the persisted phase label, so **a run whose record says
`gate_waiting` but carries no gate is now abandonable where it previously threw
`STATE_TRANSITION_DENIED`** — a refusal became an action.

**5. The `list_workflows` MCP envelope changed shape.** It gained `status`, `unreadable[]` and
`warnings[]`, and the create-a-workflow `hint` is now withdrawn when the registry holds entries it
could not read. An agent keying on `result.workflows` being present unconditionally, or on `hint`
always carrying the create steer, sees different data.

Not breaking, but worth knowing: `RunRecord` gains an optional `rerun_of`; `drainFinalizers`
returns two additional fields; `listWithDiagnostics().unreadable[]` carries more classes;
`classifyRunHealth` takes an optional `definitionError`; `realm run list --stuck` selects more runs
than before (with no change to its exit codes); and `realm workflow list` now exits 0 with a
warning line on entries that previously crashed it.

### Added

- **`drainFinalizers` returns `leftPending` and `attempted`** (additive) — the finalizers the pass
  could not run (the whole remaining set: the pass halts rank-monotonically) and every finalizer it
  leased, so a caller can name the per-finalizer escape and tell "drained nothing because there was
  nothing" from "drained something". A TypeScript consumer that types a value AS the function's
  return shape (rather than calling it) must widen. (Issue #558.)

- **`rerun_of` on the run record** — when `start_run` supersedes a terminal run under the same
  idempotency key (`on_terminal_match: 'rerun'` / `'rerun_if_failed'`), the fresh run now carries
  the superseded run's id. Stamped by the store's supersede path at creation — the one place both
  ids are in hand — and never caller-settable (`CreateRunOptions` does not gain it). Read it on
  `start_run`'s own response, which carries it on both return sites and says so in `context_hint`,
  so an agent learns of the supersede from the call that caused it — and
  afterwards on `get_run_state`, on `realm run inspect` (`Rerun of: <id>`) and in
  `realm run export`'s bundle.
  Absent on a first run and on a `reuse`. (Issue #558.)

- **`STATE_WORKFLOW_UNREADABLE`** — a new `ErrorCode` for the class realm previously reported as
  "not found": the registered copy exists (or its registry does) but cannot be read. Its message
  names the errno and the path. (Issue #558.)
- **`definition_unresolvable` run-health finding** — this run's workflow copy cannot be resolved.
  `realm run inspect`, `realm run list --stuck` (which now SELECTS every such run, including one
  whose copy is corrupt) mint it for every LIVE run — a terminal run's copy matters only to
  `replay`/`drain`, which name the repair themselves; `get_run_state` alone leaves gate-waiting
  runs out (its frozen `awaiting_human` branch never reads the definition, #331). On `--stuck` it
  renders as `definition_unresolvable (<class>) (realm run inspect <run-id>)` — the pointer is
  the surface that names the repair, the consequence and the way out, never the destructive act
  alone (a gate-waiting run's copy must be repaired before its gate can be answered, and `abandon`
  refuses it) — where `<class>` is always a word
  (`missing`, `unreadable`, `not_a_file`, `empty`, `registry_broken`, `corrupt`, `legacy`, or
  `unknown` for a failure realm could not classify — never an error code). A registry entry
  larger than 4 MiB is never parsed by the listing — a listing must not be the
  surface that detonates an expansion bomb (issue #557) — and an unread copy is never JUDGED: it
  is not a finding but a check that did not run, stated on one stderr line per definition
  (`⚠ workflow definition <id> (<size> MiB, <n> run(s)) was not inspected by --stuck (over the
4 MiB listing cap): these runs were not checked for a broken definition; realm run list
--workflow <id> lists them, realm workflow validate --registered <id> reads the copy.`), and the
  stdout verdict carries the count and the ids (`… (threshold 24h; 1 definition not inspected: <id>)`). That cap
  applies ONLY to the listing: `get()` stays uncapped, per #552's Resolution. (Issue #558.)
- **`JsonWorkflowStore.probe()` and `getSync()`** — concrete methods (off the `WorkflowRegistrar`
  interface, the `listWithDiagnostics` precedent), plus the `probeClassToError`, `probeClassOf`, `repairActFor`, `PROBE_FAILURE_CLASSES`,
  `parseFailureError` and `STUCK_DEFINITION_PARSE_CAP_BYTES` exports and the `ProbeResult` /
  `ProbeFailureClass` types. The CLI's `--stuck` closure mints the SAME errors `get()` does, so a
  broken copy speaks with one voice on every surface. (Issue #558.)
- **`getWorkflowForRun`'s `verb` and `terminalOk` options** (additive). (Issue #558.)
- **`listWithDiagnostics()`'s `unreadable` element carries `class` and `errno`** — `class` is one
  of `missing`, `unreadable`, `not_a_file`, `empty`, `registry_broken`, `parse`; `errno` is
  present only for the OS-error classes, so no fabricated errno reaches a screen. (Issue #558.)

### Changed

- **BREAKING —** **Abandoning a run releases every claim, and its recorded reason changed.**
  See **Upgrading**. `realm run abandon`, `abandon_run` and
  `realm run cleanup`'s sweep now write `in_progress_steps: []` and `claims: {}` with the seal. A
  terminal run cannot progress, so a kept claim only ever blocked `realm run purge`: a dead run was
  unpurgeable until its claim aged out. The brake on purging a just-abandoned run is now
  `--older-than` alone — purge may delete its artifacts sooner than before, and purge is still
  dry-run by default. The mode-aware claim rule is unchanged for every other seal. (Issue #558.)
- **BREAKING —** **`realm run drain --force` exits 1 and names the escape when a finalizer was left
  pending.** See **Upgrading**. It printed
  `Drained run '<id>'.` and exited 0, so `realm run list --stuck` re-offered the very same `drain`
  command forever with no way out named. It now reports how many finalizers stayed pending, names
  them, prints `realm run drain <id> --void <name> --force` once per finalizer, and exits 1. A pass
  that had nothing to run says `has no pending finalizers. Nothing to drain.` and exits 0 —
  `Drained run` now means a drain happened. `--all`'s batch summary is unchanged. The dry run (the
  default) now reads the registered copy and predicts, per pending finalizer, what `--force` will
  do: it is `actionable`, or `NOT declared by the workflow definition`, or `unknown` because the
  copy could not be read, or held under a live lease, or rank-blocked behind one. Only the first is
  something `--force` will run. The two it can never run — one the definition does not declare, one
  whose copy could not be read — carry their own `--void` command inline; a held lease and a
  rank-block are transient and do not. The closing line forks three ways so it never invites a
  `--force` that would refuse or drain nothing. (Issue #558.)

- **BREAKING —** `getWorkflowForRun` takes a full `RunRecord`. See **Upgrading**. (Issue #558.)
- `realm workflow list`'s ⚠ census prints ONE sentence per CLASS instead of one
  "could not be parsed" sentence for every failure — which was false for four of the five classes
  (a `chmod 000` file was reported as unparseable). The parse sentence itself is byte-identical to
  what it was. Its count line names what it could not count —
  `0 workflows registered; 1 entry in the registry could not be read.` — so the surface
  `validate --registered` points at never contradicts its own ⚠ line. (Issue #558.)
- `realm workflow validate --registered` refuses a corrupt, empty or unreadable stored copy with a
  clean line and exit 1, with `--json` parity, where it crashed with a stack trace — and no longer
  follows it with the not-found pointer (`Registered workflows: realm workflow list`, whose table
  omits such a copy): it says the registry holds an entry for that id and that `workflow list` counts it under "could not be read", then names the repair act. When the registry directory itself cannot be read it names the act alone — realm read nothing, so it claims nothing about the copy. Every repair clause on every surface names the act for its class — make the file readable (`chmod u+r`), remove the directory (`rm -r`) then re-register, make the registry directory readable and searchable (`chmod u+rx` — "readable" alone left a directory unsearchable and the same screen came back), re-register from source, or — for a file nothing ever registered from a source — remove it (`rm`; a walker looped on a junk file whose only offered act needed a source that never existed) — where three classes said `fix <path>`. `realm run inspect` shows the sentence once — in the run-health finding on a live run, in the definition line on a terminal one — not twice, and keeps the run's recorded workflow version in its `Workflow:` line when the copy cannot be read; the finding's reason is the composed sentence itself, no longer prefixed by a restatement of it; a live gate-less run's sentence states the consequence (`This run cannot continue until the copy is repaired.`) instead of repeating that the workflow cannot be read. (Issue #558.)
- **BREAKING —** `handleListWorkflows` resolves `{ status: 'error', workflows: [] }` where an
  unreadable registry directory used to make it reject, so a `try`/`catch` no longer fires; branch
  on `status` before trusting `workflows`. Its return type is now the `ListWorkflowsResult` union.
  Reachable through the published
  `@sensigo/realm-mcp/dist/tools/*.js` subpath. See **Upgrading**. (Issue #558.)

- **BREAKING —** The MCP `list_workflows` tool envelope changed shape (see **Upgrading**). It names every registered copy it could not read (`unreadable[]` with the file, class, errno where the OS gave one, the reason and the repair act, plus `warnings` carrying the count) and withdraws its "use create_workflow" hint while any is unreadable — it returned an empty, healthy-looking list with that hint over a `chmod 000` copy, steering an agent into creating a duplicate of a workflow that still existed; an unreadable registry directory is now a typed refusal (`status: error`, `STATE_WORKFLOW_UNREADABLE`, `error_details {class, errno, path}`). `workflow list --json`'s `unreadable[]` entries carry the same `repair` field. (Issue #558.)

### Fixed

- **The disposal surfaces now say what the record says (issue #558).** Six falsities, each
  executed on the shipped CLI before the fix:
  - `realm run purge`'s dry-run called an abandoned run with no failed step
    `resumable via 'realm run resume'` — and `resume --from <step>` then refused it
    (`Step '<step>' is not in failed_steps`). A resumable PHASE is not a resume PATH; the line now
    requires a failed step too.
  - `realm run purge` and `realm run drain` printed the PERSISTED `run_phase` one line after
    deriving the real one: a run persisted `completed` but not terminal was refused as
    `not terminal (phase: 'completed')`. Both now render the derived phase.
  - `realm run drain`'s non-terminal sentences named no way out; they now end
    `To end the run: realm run abandon <run-id>.` — or, for a run holding a live gate (which
    `abandon` refuses), a sentence naming `realm run respond` with the gate id and the eligible
    choices first, then `realm run abandon`. A run that goes non-terminal mid-drain gets no
    disposal clause: that is a live writer advancing it, not a disposal case. (dry-run exits 0,
    `--force` exits 1 as before).
  - `realm run abandon` printed `'abort' is the graceful path` — there is no `realm run abort`
    verb (`error: unknown command 'abort'`). The sentence now names the graceful path that exists:
    a workflow's own guard abort (`abort_unless`), which runs finalizers.
  - `realm run abandon` told a CLI operator to `use start_run` — an MCP tool. It now names
    `realm workflow run <the directory it was registered from>` — read from the registered copy's
    `source_dir`, with this run's params appended verbatim and shell-quoted, so the printed command
    starts an equivalent run as printed — and says where the abandoned run's evidence stays. When
    `source_dir` is absent it prints a placeholder naming the workflow.yaml instead.
  - `realm run abandon` recorded `Reason: Abandoned via abandon_run` for a CLI kill — the MCP
    tool's name on a run the MCP tool never touched. Each surface now supplies its own reason
    (`Abandoned via realm run abandon` / `Abandoned via abandon_run`); core's neutral default for
    any other caller is `Abandoned`.
- **`abandon`'s gate refusal now names the command for the surface the operator is on.** It said
  `resolve or reject the gate via submit_human_response` on BOTH surfaces —
  `realm run submit_human_response` is an unknown command, and the CLI verb is `realm run respond`.
  The core refusal is now surface-neutral and carries `gate_id`/`step_name`/`choices` in `details`;
  `realm run abandon` appends `Answer it: realm run respond <id> --gate <gate-id> --choice <one of:
…>.` and `abandon_run` appends the `submit_human_response` call, each with the run's real gate id
  and the gate's own choices. (Issue #558; found by three fresh operator walks.)
  The refusal keys on the gate itself (`pending_gate`), never on the persisted `run_phase`
  label: a record whose label says `gate_waiting` but carries no gate (the #432 class) has nothing
  to answer — it used to be refused with an "answer it" no command could obey, and now abandons
  like the `running` run it derives to.
- **The abandon kill advisory is one sentence from one place.** It was hand-typed in three
  surfaces (`realm run abandon`, `abandon_run`'s `note`, and `realm run cleanup`'s sweep summary,
  which nobody had counted). It is now `ABANDON_KILL_ADVISORY`, exported from `@sensigo/realm` and
  rendered by all three. (Issue #558.)

- **Every "can't read this run's workflow" refusal now says which of eight things is wrong, and
  how to end the run today.** The eight: the copy is missing · it is permission-denied · a
  directory sits where the file belongs · it is 0 bytes · its JSON root is not an object · its
  JSON is corrupt · it is a legacy record · the registry directory itself cannot be read. Each
  refusal names the class, the path, the way out (`realm run abandon <run-id>`; a gate-waiting
  run is told its gate cannot be answered until the copy reads and that `abandon` refuses it, and
  its repair clause ends in the answer command) and, where there is one, the repair — for a
  corrupt copy that is re-registering it; "remove the corrupt copy" repairs nothing and is no
  longer offered. (Issue #558.)
- `realm workflow list` no longer crashes with a stack trace on a `null`-root registry entry, on
  an unreadable registry directory (both print one ⚠ line and exit 0) or on a legacy record that
  carries no name or version (listed with `-` cells). (Issue #558.)
- `realm run inspect`'s `(workflow definition not found — showing run record only)` no longer
  claims "not found" for a copy that exists: the line composes through the same helper as every
  other surface and carries the class, the way out and the repair —
  `(showing run record only — <the composed sentence>)` on a terminal run, or
  `(showing run record only — the reason is in Run Health above)` on a live one, where the
  run-health finding already carries it. (Issue #558.)
- `realm run drain` no longer prints a missing or unreadable workflow copy under
  `Error loading extensions:` — nothing about extensions had failed; the copy's own composed
  sentence prints on its own line (`✗ <run-id>: …` in batch mode), and only a project-extensions
  failure wears the heading. (Issue #558.)
- A TERMINAL run's `respond`, `resume`, `realm agent --run-id` and the MCP `execute_step`,
  `append_trace` and `submit_human_response` tools no longer tell an operator or an agent to
  "retry" when there is nothing to retry — they say the run is terminal, name the derived phase,
  and still name the repair when the copy itself is broken. The surfaces whose happy path IS a
  terminal run (`drain`, `replay`, `resume`, `inspect`) never print
  "To end the run: realm run abandon <run-id>" for one — `abandon` refuses a finished run.
  (Issue #558.)

---

## [0.44.0] — 2026-09-16

The schema-admission release. Every authored JSON-Schema block — the workflow's `params_schema` and
a step's `input_schema`, `output_schema` and `trace_schema` — is now compiled at load by the same
validator realm runs with, so a block that would have killed every run start (a `params_schema`) or
every run of its step (a step block) with a bare validator error is refused at authoring time, on
the offending keyword's own line, in realm's own sentence; and a declared `params_schema` is applied
on every surface that starts a run, before any run exists (#586).

**Four BREAKING changes**, which a 0.x minor is allowed to carry: pre-1.0, breaking changes ship in
a minor when they are flagged here with upgrade guidance. One adds a load-refusal class (a
JSON-Schema block that does not compile, through every loader surface and both public string
loaders); one refuses a `start_run` / `realm workflow run` / `realm agent` call whose params violate
a declared `params_schema`, creating no run; one refuses a `create_workflow` call whose step
`input_schema` does not compile, registering nothing; one makes `validate --strict` and
`register --strict` fail on a block that trips the validator's strict mode (one of the 83 measured
blocks). Each has a pre-upgrade action below.

Read **Upgrading** before you upgrade — a registered copy that already carries a malformed block is
not re-validated by the upgrade.

#### Upgrading

Run `realm workflow validate --registered` (and `realm workflow validate` over your workflow files)
BEFORE upgrading: it reports every block that this release will refuse. Fix the schema at the cited
line — the cite is the offending keyword's own line inside the block (the block's own key line only
for a `null` or non-object block, or when the keyword sits in a list entry or in a value declared
elsewhere, e.g. at a YAML anchor — the message then says so), and the message names that keyword,
its path inside the block when it is nested, and what to type in its place.

Two members are worth naming because they used to load:

- `enum: []` inside a schema block. Issue #433 refused a declared-and-empty **gate choice source**
  and deliberately left the plain schema case loading; the validator refuses an empty `enum` at
  compile time, so it is refused now too. Declare the real values, or drop the keyword.
- An `x-…` key INSIDE a JSON-Schema block. The `x-` extension namespace (issue #559) is the TOP of
  a workflow file only; inside a schema block realm's validator refuses every unknown keyword.
  Remove it, or move it to the top of the file — the remedy names the spelling that the top of the
  file will accept (a lowercase name; a name outside the reserved `x-realm-` prefix).

The other three BREAKING items have a pre-upgrade action of their own:

- **Callers that start runs** (`start_run`, `realm workflow run`, `realm agent`): params that violate
  a declared `params_schema` are now refused before any run exists, with `VALIDATION_INPUT_SCHEMA`
  (`Invalid params for workflow '<id>': /field must be string`); on 0.43.0 the run was created and
  ran with unvalidated params. Fix the caller's params — nothing on the run side changes.
- **`--strict` gates** (`validate --strict`, `register --strict`, a CI job that runs either): a
  block that compiles but trips the validator's strict mode — a union `type: [string, number]` is
  the common one — now mints `SCHEMA_STRICT_ADVISORY`, which `--strict` escalates to a failure:
  exit 1 where 0.43.0 exited 0. Write `anyOf: [{type: string}, {type: number}]` instead (the
  advisory's remedy names the declared members), or run that workflow without `--strict` until you
  have.
- **Agents authoring through `create_workflow`**: a step `input_schema` that does not compile is now
  refused before anything is registered, in the sentence the loader mints (the strict class keeps
  the validator's words). Fix the block and call again.

A registered copy that carries a malformed block is NOT re-validated by the upgrade — `validate
--registered` reports it (naming the block; the `(line N)` comes from validating the source file),
and `workflow list` still shows it as healthy. Until a fixed file is re-registered the two members
behave differently, and both were executed: a malformed `params_schema` refuses every `start_run`
with `VALIDATION_WORKFLOW_SCHEMA` — `Workflow '<id>' declares a params_schema that is not a valid
JSON Schema — <realm's sentence: the keyword, what it must be, the value as written>. No run was
created. Re-register a fixed file — 'realm workflow validate <file>' shows the line; 'realm workflow
validate --registered <id>' names the block.` (for an unknown keyword or `format` the opener reads
`… declares a params_schema that realm's validator refuses — <the validator's words>`) — and no run
is created; a malformed STEP block does NOT stop the run from starting — `start_run` succeeds and
hands the malformed block to the driving agent verbatim in `next_actions[].input_schema`, and the
first `execute_step` of that step fails with an `ENGINE_INTERNAL` envelope whose text is a V8
`TypeError` (`Cannot convert undefined or null to object`), not the validator's message — the
bare-error envelope issue #556 owns. `validate --registered` is the detector for both.

### Added

- `SCHEMA_STRICT_ADVISORY` — a `warn`-severity loader warning for a block that compiles but trips
  the validator's strict mode (a union `type: [string, number]` is the common one). Escalated to a
  failure by `--strict` — a gate that passed on 0.43.0 fails on this release for such a block (see
  Upgrading); carried on `validate --json` under `diagnostics`. (Issue #586.)
- `compileSchema(schema, { onStrictLog? })` and `validateRunParams(params, schema, workflowId)`,
  both exported from `@sensigo/realm` — the one validator construction for authored blocks, and the
  params refusal every run-creation surface shares. (Issue #586.)
- `@sensigo/realm` also exports the parts the refusal is composed from: `describeSchemaFailure`,
  `composeSchemaFailure`, `renderAuthoredValue`, `isStrictModeRefusal`, `knownSchemaKeywords`, the
  `SchemaFailure` type and `SCHEMA_KEY_CONSEQUENCE` — so a consumer can mint realm's sentence for a
  block it compiled itself; `create_workflow` does exactly that at its own door. (Issue #586.)
- `SCHEMA_TYPED_STEP_KEYS` and `SCHEMA_TYPED_WORKFLOW_KEYS` — the authored schema-bearing keys, each
  `satisfies` its known-key list so a schema-typed key that is not a known key fails the build.
  (Issue #586.)
- `realm listen` logs a refused webhook at the same level as an accepted one:
  `webhook: rejected params_invalid — <message>`. The 400 was previously the only witness, and it
  lives in the sender's process — an operator whose upstream posted the wrong shape saw "no runs
  are being created" with nothing server-side to look at, at any `--log-level`. (Issue #586.)

### Changed

- **BREAKING —** `validate --strict` and `register --strict` fail on a block that trips the
  validator's strict mode (`SCHEMA_STRICT_ADVISORY`, above). On 0.43.0 such a block passed `--strict`
  because the validator's lines went to the console at run time, unattributed and un-escalated.
  One of 83 measured blocks; the pre-upgrade action is under Upgrading. (Issue #586.)
- The params-refusal message on `start_run_batch` and `listen` now names the workflow instead of a
  step that was never validated — `start_run_batch` printed `Invalid input for step 'item[0]'` and
  `listen` printed `Invalid input for step '<workflow id>'`; both now print `Invalid params for workflow
'<id>': /field must be string` (the batch keeps the bracketed item index at the head of each
  `failures[].reason`, and `listen`'s 400 body keeps `error: 'params_invalid'`). (Issue #586.)
- The validator's strict-mode lines no longer print to the console at run time. They were emitted
  unattributed on every compile, on every run, to an audience that could not act on them; they are
  now a `SCHEMA_STRICT_ADVISORY` loader warning carrying the offending keyword's own line, shown once by
  `validate`, `register` and `validate --registered`. (Issue #586.)
- Docs: `docs/reference/yaml-schema.md` gains "Schema blocks are validated at load" (the classes an
  author hits, the cite, the advisory and its remedies, one refusal per block per pass) and its
  `params_schema` row names every surface the schema is applied on; `cli-commands.md` documents
  `--params` validation on `realm workflow run` / `realm agent` and the two granularities of a
  `--json` diagnostic (`key` = the block, `line`/`column` = the keyword); `mcp-protocol.md`'s
  `start_run` row names the refusal. Two `realm run` misnomers for the dev runner in
  `yaml-schema.md` are corrected to `realm workflow run`. (Issue #586.)

### Fixed

- **BREAKING —** every authored JSON-Schema block is now compiled at load, by the same validator
  realm runs with: the workflow's `params_schema` and a step's `input_schema`, `output_schema` and
  `trace_schema`. A block that does not compile is refused on the offending keyword's own line by
  `validate`, `register`, `validate --registered`, `watch`, `workflow test`, `realm workflow run`,
  `realm agent`, `realm listen` and both public string loaders (`loadWorkflowFromString`,
  `loadWorkflowFromStringWithDiagnostics`), in realm's own sentence (the keyword, what it must be or
  that it is not a JSON-Schema keyword, the value as written, the path when it is nested, a remedy
  that names what to type), with a clause naming what would have died at run time. BOTH halves of
  the class are refused: the meta-schema half (`type: banana`, a scalar where a schema belongs, a
  dangling `$ref`, and **`enum: []` inside a schema block — which issue #433 deliberately left
  loading as "a schema-validity question, different class"; that question is answered here**) and
  the strict-mode half (an unknown keyword, including an `x-…` keyword INSIDE a schema block — the
  `x-` namespace of issue #559 is the top of a workflow file only — an unknown `format`). Every one
  of these was already fatal at run time, where it surfaced as a bare validator error with no line
  and no remedy. Measured population: 0 refusals over 83 real schema blocks (10 repo workflows + 34
  registered copies), 1 advisory. (Issue #586.)
- **BREAKING —** `start_run`, `realm workflow run` and `realm agent` now apply a declared
  `params_schema` before the run is created: a call that used to start a run with violating params
  is refused and **no run is created**. `start_run_batch` and `listen` already applied it. Coupled
  with the item above — the refusal's "every run start would be refused at run time" clause is true
  only because both ship together. (Issue #586.)
- **BREAKING —** `create_workflow` compiles a step's `input_schema` at its own door and refuses a
  malformed one before the workflow is registered — for every step kind, not only
  `structured_output: strict` ones. The meta-schema class gets realm's sentence and remedy; the
  strict class keeps the validator's words. An agent that used to register a workflow with a
  malformed block now gets a named error and nothing registered. (Issue #586.)

## [0.43.0] — 2026-09-16

The extension-namespace release. A workflow file can now keep a YAML anchor host — or any tooling
note — at the top of the file under an `x-` key, and `validate`, `register` and `watch` accept it,
carry it verbatim, never read it, and name it on the verdict line (issue #559, with its case rule
closed by issue #582). **No BREAKING changes:** nothing previously accepted is refused and no
public export moved. The refusal set moved in the permissive direction only — a class of top-level
keys 0.42.0 refused is now the author's — and the three refusals that remain in that area (a
`x-realm-…` key, a capital-`X-` key, a step-level `x-` key) refuse with the same code, the same
policy and the same exit as 0.42.0 did, with better sentences — the step-level message also drops
the now-pointless `did_you_mean` suggestion from its `--json` diagnostic, since the remedy is
"move it", not "did you mean". No `#### Upgrading` section is needed.

### Added

- **A top-level `x-` key is now the author's own extension namespace** (issue #559) — a place for
  a YAML anchor host (a shared enum, a reusable block) or a tooling note, the same mechanism
  Docker Compose's `^x-` provides. `validate`, `register`, and `watch` accept it without a
  warning on any surface; it is carried into the registered copy verbatim as data (the copy is
  JSON, so a YAML anchor on it resolves there, as every other anchor in the file does) and realm's
  loader and engine never read it — nor bound or check its content in any way: it is the author's
  data, not a sandbox. `validate`, `register` and `watch` name every accepted key on their own
  verdict line — for a workflow whose one extension key is `x-category-enum`:
  `Valid: code-reviewer v1 (3 steps) — 1 extension key carried, never read by realm: x-category-enum`
  — so an author who believed one configured something is told otherwise, not left to find out
  the hard way. `x-realm-` is reserved for realm's own future extension keys from the day the
  namespace opens: a key inside it refuses exactly as before, in every capitalization
  (`x-Realm-foo` and `X-Realm-Foo` both refuse as reserved — issue #582), with a message naming
  the reservation. The author's own namespace is lowercase: a case-only miss such as `X-Foo` is
  refused with a message that says so (`the extension namespace is lowercase: a key starting 'x-'
is the author's, carried verbatim and never read; 'X-Foo' is not one.`) rather than the generic
  unknown-key text, so the remedy is the right one first try. `validate --json` gains
  `extension_keys: string[]` on every arm — the accepted list on success, `[]` on every refusal
  (the `checks_not_run` shape: `[]` means "nothing accepted", not "the file has none"). The
  namespace is top-level only — step keys stay the closed #417 consumption registry, and a
  step-level `x-` key is still refused, with a message pointing back to the top of the file — and,
  when the name is in the reserved prefix, telling the author to rename it on the way, so the move
  works first try (issue #582).

  Before this change realm's posture matched GitHub Actions (refuses unknown top-level keys,
  ships anchors, no namespace); it now matches Docker Compose's mechanism and exceeds every
  surveyed engine on two points no one else does — the accepted keys are named to the author
  (Compose is silent), and the reserved sub-namespace opens on day one rather than
  retroactively (OpenAPI's `x-oai-`/`x-oas-`) — plus verbatim carriage where Kubernetes and Argo
  prune unknown fields instead.

- **`@sensigo/realm` exports `isExtensionKey`, `EXTENSION_KEY_PREFIX` and
  `RESERVED_EXTENSION_PREFIX`** (issue #559), so a consumer can partition a definition's top-level
  keys exactly the way the loader does. The already-public `findUnknownKeys` gains an optional
  `ctx.isExtension` predicate — additive: every existing call compiles and behaves identically.

### Changed

- `realm run`, `realm agent`, `realm listen` and `realm workflow test` no longer print a
  `⚠ … unknown key … — ignored` warning for a top-level `x-` key — they loaded such a file
  leniently before and still do; the loader now mints nothing for it on any surface. The verdict
  lines of `validate`, `register` and `watch` gain the extension-keys tail only when such a key is
  present; every workflow without one prints a byte-identical verdict line (issue #559 — its
  `--json` object does gain the `extension_keys` member, `[]`, on every arm).
- `docs/reference/yaml-schema.md`'s "Extension namespace" section is reversed: it used to state
  there was deliberately none, with a revisit trigger naming third-party tooling; the trigger that
  actually fired was an author's own YAML anchor host, not a third party, and the section now
  documents the namespace issue #559 ships (the old text is preserved in an HTML comment for
  context). `docs/reference/cli-commands.md` gains the `extension_keys` contract and corrects a
  sentence this change falsified — not every unknown-key warning line ends `— ignored` any more,
  since the three targeted `x-` messages carry their remedy instead; `docs/reference/mcp-protocol.md`
  states that `create_workflow` has no extension namespace (no file to carry keys into), so an
  `x-` argument is still dropped and warned about there.

## [0.42.0] — 2026-09-14

The agreement release. `realm workflow validate` now gives `register`'s exact verdict, on every
workflow, instead of a `Valid` that `register` was about to contradict (#553); a typo in the one
step key that means "a human must approve this step" can no longer silently remove the approval
(#508); and the loader's wrong-kind refusal messages are minted from a step-key consumption
registry that a conformance suite proves against the real loader and engine on every test run
(#417 PR-2, #517), with thirty of those messages' claims corrected against the engine's real
behaviour. Around that: the retry total-time cap is truthful at its boundary (#573), a Gorgias
per-ticket thread is no longer silently cut at one page (#575), `--stuck` and `watch` stop
contradicting themselves (#432, #453), an empty gate choice list is refused instead of minting an
undisposable run (#433), and two dependency bumps close four advisories.

**Five BREAKING changes**, which a 0.x minor is allowed to carry: pre-1.0, breaking changes ship
in a minor when they are flagged here with upgrade guidance. Three add load-refusal classes —
things a workflow file could do that are now load errors: an invalid step `trust` value (#508,
the one class that ALSO refuses at dispatch on already-registered copies), a declared-and-empty
gate choice source (#433), and four `workflow_context`/`context_wrapper` shapes the published
string loader used to accept (#553). The other two change what a published package does by
default: the YAML parser refuses three merge-key shapes (a security fix, #547), and
`@sensigo/realm-testing`'s GitHub mock server binds an ephemeral port instead of `3032` (#371).
Two contract edges ride alongside, listed below but not counted: what a redirected
`realm workflow run` prints where and exits with (#458), and when `realm workflow watch` exits
(#453).

Read **Upgrading** before you upgrade — the `trust` check is the one that can only be run after.

#### Upgrading

**Refusal classes, in two groups.**

DETECTABLE BEFORE YOU UPGRADE — the PRE-upgrade binary already refuses these on every FILE
surface (`realm workflow validate` for the four shapes below; `realm workflow register` for the
CLI half, which `validate` let through); only the published string loader, stored copies, and
`validate`'s own verdict are new:

- **`loadWorkflowFromString` / `loadWorkflowFromStringWithDiagnostics` refuse four shapes they
  silently accepted** (issue #553): a `context_wrapper` outside `xml`/`brackets`/`none`
  (`'context_wrapper' must be 'xml', 'brackets', or 'none' (found: '…')`), a `workflow_context`
  entry name ending in `.raw` (`workflow_context entry '…' must not end with '.raw'`) or carrying
  characters outside `[\w.]` (`… must match [\w.]+ (underscores and dots only — no hyphens)`), or
  an entry without `source.path` (`workflow_context.<name>.source.path is required`). Fix the
  workflow; there is no flag. `validate --registered` now runs the same four rules on stored
  copies, so a stored copy can fail an audit it used to pass. On the CLI, the same change makes
  `realm workflow validate` return `register`'s verdict on extension-free workflows — a missing
  `agent_profile` file (`Invalid workflow: Step '…': agent_profile '…' not found. Searched: …`) and
  an invalid `realm.yaml` at the trust root (`Error loading extensions: …`) — where it used to print
  `Valid` and exit 0. (A missing workflow file already exited 1; only its wording changes, to the
  loader's `Invalid: Failed to read workflow file: …`.) A CI gate built on `validate` can start
  failing on a workflow that `register` was always going to refuse; that is the gate working.

SURFACES AT FIRST LOAD AFTER UPGRADING — the pre-upgrade `validate` says nothing about these:

- **A declared-and-empty gate choice source is a load error** (issue #433): `gate.choices: []`,
  `input_schema.properties.choice.enum: []` with no `gate.choices` declared, and `gate: {choices:}`
  (a YAML null) beside an empty `enum`. The refusal — `Step '…': 'gate.choices', when declared,
must be non-empty — an empty list is never right …` (or its `enum` twin) — is cited at the key's
  own line. Declare at least one choice, or remove the key to fall back to the next source in
  `gate.choices ?? input_schema.properties.choice.enum ?? ['approve', 'reject']`. An already
  REGISTERED copy keeps running as before (an open gate is frozen); `realm workflow validate
--registered <id>` flags it.
- **An invalid step-level `trust` value is a load error AND a dispatch-time refusal that is NOT
  grandfathered** (issue #508 — the one item here that reaches already-registered workflows). On
  `auto`/`agent` steps `trust` accepts exactly `auto`, `human_confirmed`, `human_reviewed`;
  `guard` accepts none; `finalizer` accepts only `auto`. Anything else — a typo, the
  service-level `engine_delivered`/`engine_managed`/`agent_provided` literal on a step (six of
  realm's own nine examples carried it), the retired `human_notified` — is refused at
  `validate`/`register`/`watch` (`A step's 'trust' accepts auto, human_confirmed, human_reviewed.
Did you mean '…'? Correct the value, then 'realm workflow register <path>' — any run of this
workflow picks up the corrected definition on its next attempt at this step.`) and refused
  AGAIN by the engine before the step is claimed (`VALIDATION_TRUST_VALUE`: `refused at dispatch:
no gate opens and this step does not run; this run is now parked, non-terminal, until the value
is corrected, and any step depending on this one returns 'blocked' in the meantime`). Upgrade
  first, then run `realm workflow validate --registered <id>` on EVERY registered workflow — the
  check is new, so the pre-upgrade binary cannot report it. A flagged step starts refusing at its
  next dispatch the moment you upgrade, re-registered or not; a run mid-flight on it parks (no
  output map, no evidence, no store write — the guard runs before the step is even claimed) until
  the workflow is corrected and re-registered. The new `trust_value_invalid` run-health finding
  (`get_run_state`, or `realm run inspect` given a definition) is how you find it if `--registered`
  did not. TypeScript consumers: `TrustLevel` no longer includes `'human_notified'`.
- **The YAML parser (js-yaml 4.3.2, a security fix) refuses three merge-key shapes it accepted**
  (issue #547): a merge sequence longer than 100 entries (`abnormal merge sequence size` — no
  escape hatch; `maxTotalMergeKeys: -1` does not lift it), more than 5,000 single-key
  `<<: *anchor` merges, more than 10,000 empty-source merges. Through the workflow loader each
  surfaces as `RESOURCE_FORMAT_INVALID`; `loadFixtureFromString` propagates the raw `js-yaml`
  error. No realm workflow is affected unless it uses merge keys — none of realm's 42 tracked
  YAML files does — but a consumer feeding those published loaders such YAML must reshape it.

**Contract edges — no refusal, but a different default or exit.**

- **`@sensigo/realm-testing`: `startGitHubMockServer` binds an ephemeral port by default** (issue
  #371) — `port` defaults to `0`, not `3032`. Anything that hardcoded `http://localhost:3032`
  instead of reading `handle.url` breaks; pass `3032` explicitly to keep the old behaviour.
- **`realm workflow run` with stdout redirected: prompts move to stderr and cancellation exits 1**
  (issue #458). `realm workflow run … > log` now writes the prompts and what you type to stderr,
  and Ctrl-C / Ctrl-D exit `1` with the detach map (Ctrl-D used to exit `0`; Ctrl-C `130`). Only
  pty-driven automation that checks `$?` or parses stdout for the prompt can see this — read the
  prompt from stderr and treat exit `1` as cancellation.
- **`realm workflow watch` exits 1 when the watched directory disappears** (issue #453):
  `Error: The watched directory no longer exists — deleted, or moved out from under the watch.
Nothing is watched any more; restart 'realm workflow watch' when the path exists again.` It
  used to stay alive on the dead inode forever. A delete-and-recreate (a build step,
  `git checkout`) is survived — the watch re-arms — so only a genuine removal exits.

**What is NOT re-validated**: a definition already in the registry never re-parses YAML — only the
#508 dispatch check and the #553/#433 `validate --registered` audit reach stored copies.

### Added

- **A step-key consumption registry classifies every step field against every execution kind, and
  a conformance suite proves the classification against the real loader and engine on every test
  run** (issue #417 PR-2). Every key in a workflow step's schema, crossed with `auto`/`agent`/
  `guard`/`finalizer`, is one of: consumed (with the exact source line that reads it, and — where
  a live sub-population never reaches that line — a named advisory, a written waiver, or a
  tracked issue explaining why the silence is not a defect); prohibited (refused unconditionally,
  with the exact loader check that refuses it); prohibited only in combination with another
  field's absence (`tool_timeout` without `tools`, the one existing case); or not applicable (a
  key resolved away before any step is ever validated). A TypeScript `satisfies` clause makes a
  future step key that ships without a row a compile error, and 211 new tests (197 in core,
  14 in the CLI) drive every
  prohibited/inert/companion-conditioned cell through the real workflow loader on a
  purpose-built fixture, and check every source-code witness by exact, comment-stripped count —
  so the registry cannot drift silently from the code it describes. Zero behavior change; this PR
  is the map, not the flip. `packages/core/src/workflow/step-key-registry.ts` is the source of
  truth; see "The step-key consumption registry" in `docs/reference/yaml-schema.md`. The
  drive-flip that mints the loader's own kind-prohibition messages FROM this registry shipped in
  this same release (#517 — see the entry under Changed below).

- **`GUARD_PROHIBITED_STEP_KEYS` / `FINALIZER_PROHIBITED_STEP_KEYS` and the registry's mint
  surface are new public exports of `@sensigo/realm`** (#521, #517). The two prohibited-key
  sets are DERIVED from the consumption registry rather than hand-listed — 20 and 19 members,
  typed as computed readonly string arrays; `trust` is correctly absent from the finalizer set
  because its value-conditional check admits `trust: 'auto'`. Beside them: `MINT_WITNESS_PATTERN`,
  `CONSUMED_HOME`, `SURFACE_NAME`, `prohibitedKeysFor`, `consumedKindsFor`. None of these
  existed in 0.41.0, so nothing a consumer already imports changes shape.

- **`realm workflow validate --json`** (issue #454). Emits one JSON object on stdout and nothing
  else — a machine-readable contract for CI gates and scripted pre-upgrade audits, in both file
  mode and `--registered` mode. `valid` is the boundary truth (would a plain `register` accept
  this file), reported separately from `strict`: a warning-only workflow reads `valid: true` even
  when `--strict --json` fails and exits `1`, because `--strict` is a run mode you asked for, not
  a property of the file. `diagnostics` is issue #169's structured loader-warning channel — one
  entry per warning, `severity` always the effective severity under the default policy, never
  `--strict`'s all-error mode. `errors` carries one string per hard failure, with issue #402's
  per-step boundaries surviving as separate array entries — the same per-error granularity the
  #424 warnings channel already gave the human report, now on the machine one too. Not
  represented: the `structured_output` adoption nudge, `--explain`'s per-step detail (inert under
  `--json`), and `--registered`'s audit headers — all human-informational, never part of the
  contract. Exit codes are unchanged either way. See
  [`docs/reference/cli-commands.md`](docs/reference/cli-commands.md#realm-workflow-validate-path)
  for the full field-by-field contract.

- **`get_run_state`/`realm run inspect` (when given a workflow definition) now surface a
  `trust_value_invalid` run-health finding for any ELIGIBLE step whose declared `trust` the
  engine will refuse at its next dispatch** (issue #508). Definition-gated, like
  `resolved_gate_with_eligible_guard` — `realm run list` never sees it, `--stuck` included (that
  command's only classification call site passes no definition), and a step not yet reachable in
  the DAG stays silent about a defect it has not hit yet, rather than flooding a healthy run with
  a warning about a step nobody can act on yet. See "Trust levels" in
  [`docs/reference/yaml-schema.md`](docs/reference/yaml-schema.md#trust-levels).

### Changed

- **BREAKING — `loadWorkflowFromString` / `loadWorkflowFromStringWithDiagnostics` refuse four shapes they silently accepted** (issue #553). The `context_wrapper` enum, the `workflow_context` name rules (no `.raw` suffix, `[\w.]+` only) and `source.path`-required moved from the file loader into the shared parser, so every surface — file, string, `validate --registered` — refuses them with one text, `Invalid workflow: … (line N)` on file surfaces. The file loader's inline profile resolution is now the exported `resolveAgentProfiles(definition, workflowDir)` (`@sensigo/realm`), which `validate --registered` runs against the recorded source tree; new in this release — nothing a consumer already imports changes shape.
- `realm workflow validate` now attempts real secret resolution before degrading to sentinel — it READS the deployment manifest's declared secret sources (dotenv files at the trust root, the environment) exactly as `register` does; it writes nothing. The degradation's second line says `Validating with SENTINEL credentials` (register's says `Registering`). Under `--json` those two ⚠ lines go to stderr; stdout stays the JSON object.
- `validate --registered` replaces its hand-typed "not audited here" line with a derived one, one check beside its own reason — `N check(s) not run: <check> (<reason>)[; <check> (<reason>)]` — and `--json` gains `checks_not_run: [{ id, reason }]` on every arm (`[]` in file mode, never absent, and also `[]` on any `valid: false` arm — a refusal ends the audit and is its own reason). A non-empty set never flips `--strict`, but the verdict line now names the count (`Valid: … — N check(s) not run`, `; `-joined with a failing `--strict`'s own clause when both fire). A copy created by the MCP `create_workflow` tool (`origin: 'agent'`) never records a source tree at all, whatever version created it, and its not-run reason says so instead of naming a version. `--extensions-module` now applies in `--registered` mode too; when the extensions check itself could not run (its recorded `trust_root` is gone), the reason gains `; --extensions-module not applied` rather than silently dropping the override.

- **Wrong-kind step-key refusals are now minted from the consumption registry, with
  where-the-key-actually-lives consequence clauses** (#517, the #417-PR2 drive-flip). What changes
  on screen: the generic "is not valid on execution" / "is only valid on execution" messages now
  carry a witness-backed consequence clause and remedy (for example, `timeout_seconds` on a guard
  step is now refused with "the engine's execution loop enforces it as the time-bound on auto
  dispatch and on a finalizer's drain" and its remedy), and cite the
  offending KEY's own line instead of the step's; a key that used to draw several differently-worded
  kind verdicts on one step draws exactly ONE (`agent_profile` on a finalizer: two errors before,
  one now; `tools` on a guard: two kind refusals collapsed to one — its two companion-rule errors,
  which are not kind refusals, still fire); a step with several misplaced keys reports them in YAML
  declaration order; and `tools` on a non-agent step no longer appends `without 'handler' defined`
  (that clause belongs to the agent-with-handler conflict, which keeps its own unchanged error).
  The refusal POPULATION is unchanged in both directions — every key × kind refused before is
  refused after, and nothing newly refused (golden-proven against the pre-flip loader over all 140
  constructible registry cells); the six bespoke four-clause messages are byte-identical. One
  narrowing on MALFORMED steps: when `execution` is missing or invalid, the per-key kind advice
  that used to fire alongside the execution error no longer does (the registry has no row for a
  kind nobody declared) — such workflows are still refused, by the execution error itself.

- **BREAKING — `@sensigo/realm-testing`'s GitHub mock server binds an ephemeral port by
  default; and the house test-suite is de-starved** (issue #371). A structural class of local flakiness — every
  bare `npx turbo run test --force` (the review command every MA/IA run has used) racing at
  turbo's default concurrency, oversubscribing the box 2× because the de-starvation pairing this
  repo shipped once before (`maxWorkers: '50%'` + `turbo run test --concurrency=2`) lived only in
  the root npm script, never in `turbo.json` itself — is now closed structurally: `turbo.json`
  carries a top-level `"concurrency": "2"`, so every invocation, bare `--force` included,
  inherits the pairing (the npm script's own flag stays as belt). Measured cost: `lint` is the
  one task whose graph is fully independent across all four packages, so capping its concurrency
  costs several real seconds (~5-8s on the dev boxes measured); cold and incremental `build` cost
  is negligible by comparison, since `core` must build alone before the other three regardless of
  any concurrency setting. `test` wall-clock time is unaffected. Alongside the structural fix, the
  heavy-cell population that had grown without inheriting the suite's own surgical-timeout
  doctrine now carries budgets again (test-only; no semantic assertion changed). Separately,
  `startGitHubMockServer` now defaults to `port: 0` (an OS-assigned ephemeral port) instead of the
  fixed `3032` — hermetic by default, so two concurrent checkouts or suites on one box can no
  longer collide on that port.
  Passing an explicit port still works exactly as before; `handle.url` always reflects the port
  actually bound, so existing callers reading `handle.url` (rather than hardcoding the old
  default) are unaffected either way.

- **BREAKING — an invalid step-level `trust` value is now a load error, and a dispatch-time
  refusal too** (issue #508). Before this release, `trust` was validated NOWHERE: a typo
  (`trust: 'huamn_confirmed'`), the SERVICE-level `trust` literal used on a step by mistake
  (`trust: engine_delivered` — six of realm's own nine shipped examples carried exactly this
  confusion), the retired `human_notified` value, `null`, or any other non-matching value all
  loaded clean and ran with **no gate at all** — the step executed unattended on a value the
  author believed required human approval. On `auto`/`agent` steps `trust` now accepts exactly
  `'auto'` / `'human_confirmed'` / `'human_reviewed'` (absent is still `'auto'`, unchanged) —
  `guard` accepts none of the three, and `finalizer` accepts only `'auto'`; anything else
  refuses at `validate`/`register`/`watch` with a message naming the offending value, the
  consequence, the accepted set, and the remedy. The engine ALSO refuses it again immediately
  before dispatch — the part that is **not grandfathered** (see Upgrading above): unlike a
  loader-only rule, this check reads the CURRENT stored definition on every dispatch, so an
  already-registered workflow carrying a bad `trust` value starts refusing at that step's next
  attempt, with no re-registration needed to trigger it and none possible to avoid it.
  `human_notified` is retired from `TrustLevel` (zero real consumers — nothing ever read it);
  `human_reviewed` is kept as a reserved alias of `human_confirmed` — no distinct "challenge"
  mechanism exists — pending issue #531. The agent protocol (`get_workflow_protocol`) briefs a
  refused step honestly ("the engine will refuse it… do NOT call execute_step") instead of the
  previous "none — engine handles this automatically" (auto) or "YOU execute this step" (agent),
  both false for a step that will never run.

### Fixed

- **`realm workflow validate` ≡ `realm workflow register`** (issue #553): validate takes register's admission path — file loader, unconditional project-extensions pass, real-then-sentinel secret resolution, `config_schema` two-pass — so the five refusals validate never ran on extension-free workflows now fire with register's exact message and exit code: a missing `agent_profile` file (`Invalid workflow: Step 's1': agent_profile 'x' not found. Searched: …`), the `context_wrapper` enum, the two `workflow_context` name rules and `source.path`-required (each `… (line N)`); an invalid `realm.yaml` at the trust root (`Error loading extensions: …`, byte-identical); an unresolvable manifest secret (the same ⚠ block, then `Valid:`); a missing file (the loader's `Failed to read workflow file: …` sentence, `Invalid:`-prefixed on validate, `Error:`-prefixed on register). `validate --registered` runs the four context rules on the stored copy and resolves profiles and the manifest against the recorded source tree when it still exists. Three shipped examples (`07-issue-triage`, `08-pr-review`, `09-webhook-pr-review`) now print their manifest-secrets ⚠ block on `validate` as they always did on `register`. `hasTopLevelExtensions` (the pre-scan that chose the string loader) is deleted. An empty `workflow_context` entry (a name with nothing under it, e.g. `notes:`) used to crash `register` with a bare `Cannot read properties of null (reading 'source')` while `validate` said `Valid`; both now refuse it identically as a missing `source.path`.
- **docs: `register` never incremented the version, and `register --strict` never shared `validate --strict`'s warning surface** (issue #561): `cli-commands.md` now states what each actually does.
- **The retry total-time cap is truthful at its boundary** (issue #573): a `STEP_TIMEOUT` of an attempt whose bound was the remaining budget now always records `exhausted_by: 'total_timeout'` — by construction, not by a clock comparison (Node/libuv timers can fire early against any clock — typically under 1 ms — so the comparison could say "budget left" after the timer had already fired — about one fire in a hundred on a developer machine; on one PR, both of its two CI runs went
  red on their first attempt); at `total_timeout_seconds` equal to `timeout_seconds` the first attempt is bounded by its own timeout and is never reported `clipped_to_ms` (the budget was read twice, a millisecond apart); elapsed budget is measured on the monotonic clock; `duration_ms` stays wall-clock and may read slightly below the bound. The cap value and the claim horizon are unchanged. The `reliability.test.ts` boundary cell that reddened CI at random is now deterministic.

- **Thirty wording defects in the loader's minted kind-refusal messages, each an executed or
  source-traced false/overbroad claim about the engine, are corrected against the engine's real
  behavior** (issue #417; the message-claim-truth sweep of the #517 registry mint). The sharpest:
  `trust`'s guard refusal claimed the human gate is minted "before the step runs" — the gate
  actually opens on the step's produced output, AFTER the work (and its side effects) ran;
  `trigger_rule`'s guard refusal claimed a smuggled rule "would gate nothing" when the engine
  would consume it and silently change when the guard runs; `input_map`'s finalizer refusal
  claimed the key "would map nothing" when the finalizer drain resolves it in full;
  `handler`'s refusal claimed the engine "dispatches work through it on agent steps" when the
  agent path only advertises the handler as the next action's tool; `service_method`'s refusal
  named the sibling `operation` key's axis. Remedies now name the condition that makes the key
  live (`uses_service` for the adapter-dispatch family), never a destination where it would be
  silently dead, and carry the open re-admission issues (#360 for `when` on finalizers, #366
  for guard gating) per the four-clause policy. `ConsumedHome.mechanism`/`remedy` are now
  per-kind-capable so one shared string can no longer be true for one refused kind and false
  for the other; the truth cells assert every variant. Message fronts are byte-unchanged
  (golden family (b) holds); the refusal population is unchanged.
- **The `RETRY_INERT_NON_AUTO` and `TOTAL_TIMEOUT_NON_AUTO` advisories no longer co-fire beside
  the finalizer's `retry` refusal** (issue #417). Both advisories' population gate is now the
  registry's own `retry` cell (they fire exactly where the key is admitted-but-inert:
  agent/guard), so a refused finalizer gets the refusal alone — previously the same thrown
  error carried warnings claiming the config is "not an invalid one" beside the error saying it
  is invalid, that "the built-in dispatch path never throws for these steps" (the drain throws
  routinely), and that "an embedder-supplied throwing dispatcher may still consume this config"
  (no dispatcher can reach a finalizer's retry). The guard arm's embedder-dispatcher sentence is
  dropped for the same reason (guards are evaluated inline — no dispatcher, no retry read); the
  agent arm, where the sentence is execution-true, is unchanged. A step whose `execution` value
  is not one of the four kinds no longer draws these advisories either (it is already refused by
  the invalid-execution error; same disclosure class as the #517 malformed-kind narrowing).
  `when`'s depends_on-reference leaf check no longer tells a finalizer author to "Add it to
  depends_on" (a dead pointer — `depends_on` is itself prohibited there); that kind mints
  "Use 'run.params.*'" instead, forked on the registry's own `depends_on` cell.
- **`realm workflow run` detaches cleanly and exits truthfully with stdout redirected, not just
  in a bare terminal** (issue #458). With stdout piped (`realm workflow run … > log`), Ctrl-C
  used to die on the raw signal path — exit `130`, no detach map, a live wedged run left behind
  with no guidance at all. Ctrl-D was worse: the pending prompt never settled, the process
  **exited `0`** — a false success to any script or cron — with that same wedged run and zero
  words about it (the underlying node mechanism: readline's Ctrl-C/Ctrl-D abort path was fixed
  upstream in terminal mode only — nodejs/node#54030 — and the non-terminal case was reported
  and closed `not_planned` at nodejs/node#60344, so waiting for an upstream fix was never an
  option). Both keys now detach with the existing #447 map and exit `1` in every wiring,
  because terminal mode is keyed on **stdin's** TTY-ness rather than stdout's — the one route
  into node's fixed abort path, and true here by construction since dev-mode run already
  refuses a non-terminal stdin (issue #426). The visible side effect operators will notice:
  when stdout is not a terminal, prompts and what you type move to stderr, joining the cancel
  map (which already printed there) — the log kept by `> log`/`| tee log` now carries the pure
  run narrative instead of being interleaved with the conversation. One corner accepted
  honestly: redirect both stdout and stderr and you type blind, but cancelling and the exit
  code stay truthful regardless.

- **`realm run list --stuck` no longer shows a self-contradicting row for a divergent store
  record** (issue #432). A record whose persisted `run_phase` says `running` while it actually
  carries a live `pending_gate` used to select into `--stuck` as idle (`never_claimed_idle`, the
  bare `idle:` tail) on the SAME line that rendered the derived `gate_waiting` — one row telling
  two stories about itself. The cause: `run-health.ts` classified on the persisted `run_phase`
  field at two of its checks (the idle finding, and the claim-kind fork that names a sibling
  step's wedge `stale_claim` vs. `wedged_gate_sibling`) instead of the derived phase every OTHER
  check in the file already uses. Both now key on the same derived truth, computed once per
  classification: a divergent record now classifies as what it actually is — an un-expired live
  gate is never idle (it drops out of `--stuck` entirely; plain `realm run list` still shows it,
  with its gate tail; the gate-kind findings own its story once it expires), and a wedged sibling
  claim on such a record is correctly labeled `wedged_gate_sibling`, not `stale_claim`. This makes
  the `--stuck` selector docs' own rationale, and the 0.40.0 changelog's "every run the list shows
  says why" claim, true for this population too. Three OTHER persisted-`run_phase` control-flow
  reads survive elsewhere in the engine (an idempotency-policy fork, an abandon-run refusal
  disjunct, and a run-agent exit-tail check) — tracked separately at issue #499, not fixed here.
  No CLI or docs changes: existing consumers were already coherent for every record shape they
  construct, and this fix does not touch anything they display.

- **BREAKING — a declared-and-empty gate choice source is now a load error, in all three shapes
  it could take** (issue #433). `gate.choices: []`, a gate-trusted step's `input_schema.properties.
choice.enum: []` with no `gate.choices` list declared, and `gate: {choices:}` (a YAML-null
  value) paired with an empty `enum` all used to load clean — and then mint a gate no response
  could ever resolve: the dev-mode prompt rendered the unanswerable `Choice []:`, every
  `submit_human_response` was refused against a trailing-empty expected list (`Choice 'approve'
is not valid. Expected one of: `), `realm run inspect` printed no `Choices:` line at all, and
  the run had no way out — `abandon` refused with advice that could never work ("resolve or
  reject the gate via `submit_human_response`" — impossible against an empty list), and `purge`/
  `drain` both refused a non-terminal run. Without an authored `gate.timeout_seconds` +
  `on_expiry` expiry, such a run was **permanently undisposable**. All three shapes are now
  refused at load time with a four-clause message naming the mechanism, the consequence, and the
  remedy — declare at least one choice/enum value, or remove the key to fall back to the next
  source in the chain (`gate.choices ?? input_schema.properties.choice.enum ?? ['approve',
'reject']`) — cited at the offending key's own line where the source map can place it.
  **Grandfathering**: a workflow already registered with an empty choice source keeps running
  exactly as before (this is a load-time check, and an already-open gate is frozen regardless);
  `realm workflow validate --registered` now flags such a stored copy for free. There is no
  runtime mirror — the population is load-time-reachable only, confirmed empty in every shipped
  example and fixture.

- **`realm workflow watch` no longer sits silently alive on a directory that is gone, and no
  longer misattributes edits to a directory it left behind** (issue #453). Deleting the watched
  directory used to print one `ENOENT` line and then keep the process running forever, watching
  nothing — no further edit, anywhere, ever registered again. Moving the directory was worse: the
  watcher silently followed the old inode, so every save into the _moved_ copy printed a
  misleading `Invalid: Failed to read workflow file: ENOENT …` naming the _old_ path, blaming a
  file the operator had just correctly saved. Both are now the same honest outcome: `watch`
  prints `Error: The watched directory no longer exists …` and exits `1` — no more waiting on a
  directory that will not come back; restart once the path exists again.
  A fast delete-and-recreate (a build step, a `git checkout`) is now a **new capability, not
  just a fix**: previously it ended in exactly the same silent death as the directory being
  genuinely gone (one transient re-registration, then nothing ever again); `watch` now tells the
  two apart and re-arms itself on the recreated directory instead of going quiet or
  misattributing. The `profiles_dir`, watched alongside the workflow, follows the same rule but
  is never fatal on its own: its disappearance now prints a line saying so, and the workflow YAML
  keeps being watched as before — previously it just went silently dead.
  One case remains unobserved, stated rather than silently accepted: if an _ancestor_ of the
  watched directory moves and nothing inside changes afterward, the watch has no signal to act on
  and stays pointed at the old location — moving the watched directory itself, by contrast, is
  detected.

- **A dev-mode run's id-addressed follow-ups now say why they can't find the workflow** (issue
  #456). `realm workflow run <file>` never registers the workflow it runs, so the commands the
  #447 detach map itself points an operator at afterward — `respond`, `resume`, `drain` — used to
  fail with a bare `Workflow not found: …`, a dead end with no next step. They now say what
  usually happened and what to do about it, the same remedy `realm agent --run-id` has shipped
  since #411: `… — most often this run was created from a file without --register. Register the
workflow (realm workflow register <file>) and <verb> again.` (`<verb>` names the command that
  just failed.) The MCP tools an agent drives — `submit_human_response`, `execute_step`,
  `append_trace` — carry the identical remedy in their error envelope, verb "retry", with the
  error code preserved so an agent can still act on it programmatically. Twelve run-context call
  sites, across the CLI and the MCP server, are now unified onto that one remedy through a single
  shared, exported helper — `getWorkflowForRun` (public API, alongside `JsonWorkflowStore`) —
  which `realm agent --run-id` itself now calls too, in place of the inline version it carried
  before.

- **A loader warning's `— ignored` clause no longer flips to a different clause depending on
  whether this run is about to refuse the workflow over it** (issue #540). Every warning line now
  reads `— ignored` unconditionally — a true statement about what the parse did with the key,
  on every surface, whether or not the run goes on to refuse over it. Previously, on the three
  boundary commands (`validate`/`register`/`watch`), a warning that resolves to `'error'` under
  the default policy was rewritten to `— REFUSED below`; that rewrite could name the WRONG cause
  (a hard, unrelated error below the warning, not that warning's own escalation) and, being an
  unanchored first-occurrence string replace over the whole rendered line, could corrupt an
  author's own step name or key value if it happened to contain the literal substring `— ignored`.
  **What moves, and what does not**: the refusal itself is unaffected — the same three commands
  refuse the same workflows, for the same reasons, with the same exit code. What changes is only
  the WORD next to the warning; the fact of the refusal is stated separately, immediately below,
  by the existing `Invalid: N warnings, M escalated to an error by policy: CODE 'key'` line on the
  boundary-refusal path. **The information this cost** (tracked as issue #544, not fixed here): on
  three unrelated arms — a hard load error carrying accumulated warnings, the orphaned-manifest
  refusal, and an extensions-load failure — the `errors[]` field (or its human-mode line) never
  named the escalated key even before this change; an author who fixes the unrelated hard error
  first, re-runs, and only then meets the unknown-key warning gets a two-pass round trip where
  one pass would do. `docs/reference/yaml-schema.md` and `docs/reference/cli-commands.md` are
  updated to match; no JSON field or schema changed.

- **Two loader advisories no longer assert mechanisms that do not exist** (refs #524, the silent-
  production members). `TOTAL_TIMEOUT_BELOW_ATTEMPT` (an `execution: auto` step whose
  `retry.total_timeout_seconds` is below its per-attempt timeout — or at or below it when
  `retry.on_timeout: true`) claimed "a retry can never
  occur before the cap fires" — false: the engine's retry decision has no cap conjunct, and a fast
  retryable failure retries while `max_attempts` allows it (executed: timeout 100s / cap 50s /
  max 3, attempt 2 succeeded). The text now states what the engine does: each attempt is bounded
  by the remaining cap, an attempt that runs to its bound exhausts the cap with no retry, and a
  faster failure still retries while `max_attempts` allows and its backoff fits the remaining cap.
  Off `execution: auto` the advisory still renders beside the kind refusal that already makes the
  workflow invalid — a population gate that would exclude it there is tracked separately (#529),
  not shipped here. The `DEAD_GATE_CONFIG` gate advisories (`on_expiry` without
  `timeout_seconds`, `default_choice` without `settle_default`, `reminder_seconds >=
timeout_seconds`) told a step with no gate trust to "set a timeout" — following it silenced the
  advisory while the whole `gate:` block stayed inert (no gate is ever minted without `trust:
human_confirmed`/`human_reviewed`). On such a step the loader now emits ONE advisory naming the
  true cause; gate-trusted steps keep the member advisories byte-identical. `validate --registered`
  surfaces both corrected texts on already-registered copies too (executed).
- **`GorgiasAdapter.get_messages` no longer silently truncates a per-ticket thread at 30 messages
  while reporting `truncated: false`** (issue #575) — the per-ticket endpoint's page-based
  pagination (`next_page`) is now followed the same way the cursor-based endpoints' `next_cursor`
  already was.

### Security

- **BREAKING — bumped `js-yaml` 4.3.1 → 4.3.2, fixing a HIGH-severity denial-of-service in the
  workflow YAML
  parser ([GHSA-2883-xcg3-v3hh](https://github.com/advisories/GHSA-2883-xcg3-v3hh) /
  CVE-2026-84375, CVSS 7.5).** The sequel to the v0.30.0 bump that introduced the
  `maxTotalMergeKeys` budget: that budget counted only _copied_ keys, so a merge source with zero
  keys cost nothing against it while still driving a full pass over the source sequence — linear
  bytes bought quadratic work. Lockfile-only, within the existing `^4.2.0` range; no manifest change.
  This was not a realm configuration lapse: the `maxTotalMergeKeys` knob is inert against this
  payload at every value including `0`, and realm's defaults were already the documented ones.
  Exposure: every first-party parse reads an operator-named file, but `loadWorkflowFromString` /
  `loadWorkflowFromStringWithDiagnostics` (`@sensigo/realm`) and `loadFixtureFromString`
  (`@sensigo/realm-testing`) are published and take arbitrary text, so a consumer feeding them
  untrusted YAML was affected — which is why this ships regardless. **Behaviour change — unlike the
  v0.30.0 bump, 4.3.2 is not parsing-neutral.** Three populations newly refuse: a merge _sequence_
  longer than 100 entries (`abnormal merge sequence size` — and this cap has no escape hatch:
  `maxTotalMergeKeys: -1` does not lift it); more than 5,000 single-key `<<: *anchor` merges (each
  merge source now costs a budget unit on top of its keys, so the effective 10,000 ceiling is halved
  for that shape); and more than 10,000 empty-source merges (previously unbounded — the
  vulnerability). Through the workflow loader each refusal surfaces as the catchable
  `RESOURCE_FORMAT_INVALID`; `loadFixtureFromString` propagates the raw `js-yaml` error. realm's
  own corpus is unaffected _by construction_ — none of the 42 tracked YAML files contains a merge key;
  the only four in the repository are single-anchor `<<: *d` scalars in three core test files, and
  those passed 231/231 on 4.3.2 when the bump landed. (Issue #547.)

- Bumped `hono` 4.13.0 → 4.13.7 (transitive via `@modelcontextprotocol/sdk`, which declares
  `hono ^4.11.4` directly, and `@hono/node-server`, which peers on `^4`; in-range, lockfile-only,
  Dependabot #550): three moderate advisories, all `< 4.13.5` —
  [GHSA-gqvv-2mrq-wpjv](https://github.com/advisories/GHSA-gqvv-2mrq-wpjv) / CVE-2026-84365 (`toSSG()`
  writes outside the output directory), [GHSA-g6gw-c38x-mqfc](https://github.com/advisories/GHSA-g6gw-c38x-mqfc)
  / CVE-2026-84364 (unbounded dot-notation nesting in `parseBody()`), and
  [GHSA-crvj-82cr-hjcx](https://github.com/advisories/GHSA-crvj-82cr-hjcx) / CVE-2026-84363 (the query
  parser reads parameters after the URL fragment). Exposure NONE, derived by execution rather than
  inherited from the v0.31.0/v0.34.0 triages: realm's only path to `@hono/node-server` is
  `realm serve` (`listen`'s webhook receiver is a separate plain `node:http` server that touches
  neither hono nor the SDK), a plain `node:http` server handing each request to the SDK's
  `StreamableHTTPServerTransport`, which imports only the `getRequestListener` adapter from
  `@hono/node-server` and nothing from `hono` — the adapter itself loads only `hono/ws`, an
  import-free helper; its delegate
  reads the URL through the web-standard `URL` API and the body through `Request.json()`. realm never
  constructs a Hono app or `Context`, so `toSSG`, `parseBody` and Hono's query parser are unreachable.
  Fixed in-range regardless. (Issue #546.)

- **A typo'd, confused, or otherwise unrecognized step-level `trust` value silently disabled its
  human-approval gate — no CVE; realm-local** (issue #508). `execution: auto`/`execution: agent`
  steps have accepted an unvalidated `trust` field since human gates first shipped: the engine's
  gate mint matched only the two literal strings `'human_confirmed'`/`'human_reviewed'`, and
  every other value — including the dominant real mistake, the SERVICE-level `trust` literal
  (`engine_delivered`/`engine_managed`/`agent_provided`) used on a step by accident — fell
  through untouched and ran the step with no gate and no warning. **The affected window is
  2026-04-03 (the commit that shipped human gates) through this release** — not literally "the
  very first commit": that commit predates any code at all (design docs only), and `TrustLevel`
  itself landed one day earlier, on 2026-04-02, with no gate mechanism yet to be unvalidated
  against. Contrast the v0.40.0 changelog's `#407` redaction entries, each scoped to a narrow,
  precisely-dated window of similar size; this one is wide because the defect is as old as the
  feature it undermines. No data was exfiltrated or corrupted by the defect itself — it is a
  missing CONTROL, not a leak — but a workflow author relying on `trust: human_confirmed` to
  require a human sign-off before an irreversible action (approving a payment, merging a change,
  sending a notification) got silent unattended execution instead, whenever the declared value
  did not match one of the two accepted literals exactly. See the Changed entry above for the fix.

---

## [0.41.0] — 2026-09-03

The CLI-honesty release. Sixteen fixes make the CLI's operator surfaces — `workflow run` (dev
mode), `watch`, `test`, `validate`, `register`, `agent`, and the `run` group — stop crashing,
lying, or going silent, including two behaviors broken since the day they shipped: `watch`
exited after roughly 0.6 seconds and never watched anything, and a dev run exited 0 on `failed`
and `aborted`. Two operator features land — `realm workflow list` with
`validate --registered`, the pre-upgrade audit, and `realm listen --llm-timeout` — alongside a
unification of the CLI's warning and error grammar and three security fixes, one of which
closes a redaction hole whose exposure window is 0.40.0 only.

**One BREAKING change**, which a 0.x minor is allowed to carry: pre-1.0, breaking changes ship
in a minor when they are flagged here with upgrade guidance. This release carries no new refusal
classes — nothing a workflow file does becomes a load error. What changes are contracts around
the edges: what gets redacted, what a dev-run's exit code means, and how long `watch` runs.

#### Upgrading

- **The redaction boundary moved, in both directions** (issue #407 — the BREAKING change).
  Boolean- and dotted-version-shaped launcher values are no longer redacted from error messages
  and persisted tool results, and a path under `$HOME` keeps its tail:
  `Require stack: [REDACTED]/packages/…`. Anything matching the exact placement of `[REDACTED]`
  in messages or evidence will see different text. In the other direction the entire
  `npm_package_*` namespace and `npm_lifecycle_script` are swept again, closing a 0.40.0-only
  hole: **if you launched realm under yarn 1.x on 0.40.0 with a secret in any package.json
  field, treat that secret as exposed in that machine's messages and run records — rotate it and
  purge the affected runs.** Records written by earlier releases are not rewritten.
- **`realm workflow run` exit codes now tell the truth** (issue #468). Every terminal phase but
  `completed` exits 1 — previously `failed` and `aborted` exited 0 — and a stalled workflow exits
  1 with a detach map instead of vanishing with a live run behind it. (Completed-with-failed-steps
  still exits 0, outcome-keyed.) Terminal automation driving the interactive runner through a pty
  and checking `$?` will start seeing 1. Plain scripts cannot hit this: non-TTY stdin is refused
  before any run is created (issue #426), and a prompt re-asks on bad input instead of sealing it
  (issue #459).
- **`realm workflow watch` no longer exits after one pass** (issue #449). It now holds the
  process open until Ctrl-C — as its own banner always promised. Anything invoking `watch` where
  a one-shot was meant (cron, CI) will now hang for the job's timeout; use
  `realm workflow register` there.

### Added

- **`realm workflow list` and `realm workflow validate --registered <id>`** (issue #427). The
  registry was a black box: `register` wrote into it, everything else read from it by id, and
  nothing showed an operator what was in there — so a definition registered under an older realm
  sat invisible until something tried to use it.
  `workflow list` prints what is registered, marking each definition current or legacy.
  `validate --registered <id>` then audits any one of them: it strips the keys the loader stamps
  at registration, feeds the rest back through the real loader, and reports what re-registering
  that definition today would say. No rules are duplicated, so the audit cannot drift from what
  `register` accepts.
  It finds real things. On a working machine it flags registered workflows carrying
  `auth.token_from`, removed in v0.14.0 — they run today, and today's loader refuses them
  verbatim. It audits the loader you have INSTALLED, so the journey is upgrade the CLI first,
  then audit; that is safe because grandfathering means looking changes nothing.

- **`realm run ./some/path` now points at the right command.** `realm run` manages run instances;
  the dev-mode runner is `realm workflow run`. A path-shaped token now gets that pointer instead
  of a bare unknown-command error. Every other unknown token still falls through to commander,
  near-miss suggestions included.

- **`realm listen --llm-timeout <seconds>`** (issue #409). The operator's fallback per-attempt
  ceiling for the drives a listen process spawns. A step's own `llm_timeout_seconds` still wins;
  this fills in for steps that author none, which previously had no route to anything but the
  600-second default.
  There is deliberately no default on the flag: absent means no passthrough, so each spawned drive
  derives its own fallback and its run record carries no declared per-attempt value — a fallback
  nobody chose is not recorded as a declaration. Behaviour without the flag is unchanged.

### Changed

- **Every warning line carries the same `⚠ ` prefix** (issue #444). One `validate` run could
  print three grammars at once: unknown-key warnings were prefixed, most advisory warnings
  rendered bare, and two carried their own two-space `⚠  ` baked into the message. The prefix now
  belongs to the renderer alone and every code gets it — on validate, register, watch and test,
  and on the lenient loader's stderr for run, agent and listen. Message text is unchanged; the two
  formerly-baked messages lose only their duplicate prefix, so those lines change by exactly one
  space.

- **`realm workflow validate` no longer blames the workflow for an extensions failure**
  (issue #445). On a workflow that declares `extensions:`, anything that went wrong while loading
  its modules or its deployment manifest was reported as `Invalid: …` — an unresolvable module
  path, a malformed `realm.yaml`, or the orphaned-manifest refusal, all phrased as though the
  workflow itself were wrong, sending the author to the wrong file. Those now read
  `Error loading extensions: …`, matching what `realm run` has always said about the same
  failures.

- **The CLI's refusals and summaries read like sentences** (issue #425). Five things an operator
  meets constantly, each slightly wrong:
  A workflow with several problems reported them as one paragraph joined by semicolons — and
  since a loader message can itself contain a semicolon, there was no reliable way to see where
  one ended. Each error now gets its own line under a count: `Invalid workflow — 2 errors:`.
  The array is `WorkflowError.errors` — public API, named here for the same reason: a caller
  catching `WorkflowError` directly can read the same boundaries the render uses.
  The escalation line said "at least one is escalated to an error by policy" above a list of
  warnings, leaving you to work out which. It now names them:
  `Invalid: 2 warnings, 1 escalated to an error by policy: UNKNOWN_STEP_KEY 'dependson'`.
  `realm workflow watch` timestamps every line it prints except its warnings, which floated free
  of the save that produced them; they now sit under a timestamped, counted header.
  A one-step workflow said `(1 steps)`, and the protocol summary said `1 of 1 steps require agent
action. 0 are handled automatically` — every count now agrees with its own noun and verb.
  And a loader refusal reads the same on every command: `register`, `test`, `agent` and `run`
  printed `Error: Invalid workflow: …`, saying "invalid" twice before anything actionable.
  Errors that announce nothing on their own keep the prefix — the split is by family, not a
  blanket drop.
  One further text change comes with that last item: an unreadable file passed to `realm workflow run`
  used to print `Error loading workflow: …` and now prints `Invalid: …`, the same prefix every
  other command already used for the same class.

- **`realm workflow validate` says the structured_output nudge in one line** (issue #422). It used
  to print one line per caveat per step — fourteen lines on a green validate of
  `examples/06-ticket-router`, nine on `examples/02-ticket-classifier`, on files that never
  mention `structured_output` at all. Now a default run ends with a single graded line: how many
  steps are ready, how many of those carry caveats, how many are one change away. The full
  per-step detail is unchanged and moved behind `realm workflow validate --explain`, and
  `REALM_NO_NUDGE=1` silences the summary for good.
  A step that has already opted in is unaffected: its caveats print on every run and are never
  silenced, because advice about config you DECLARED is a diagnostic, while advice about config
  you COULD adopt is one line you can turn off. Nothing here touches exit codes or `--strict`.
  The form follows the field: no surveyed tool prints per-item adoption advice on a clean run,
  and the converged shape everywhere is one aggregate line plus a named detail command plus a
  durable silencer.

- **Loader line cites now say WHICH line they found** (issue #420). Every positioned loader
  message read `(line N)`, whether the number was the offending key's own line or the step's —
  and the two are often twenty lines apart on a long step. An author sent to the declaration
  instead of the field had no way to tell which had happened. The prose is now univocal:
  `(line N)` is always the offending key's own line, and `(step at line N)` is always the step's.
  Messages that name a key keep the exact text they had; only the ones that were falling back to
  the step, and the step-scoped messages that never had a key to point at, read differently.
  The structured channel (`line`, `column`, `endLine`, `endColumn`) is untouched — it always
  carried the distinction; only the prose was ambiguous.

### Fixed

- **`realm workflow run` no longer dies silently on a typo'd gate choice, a schema-violating
  answer, or a stalled workflow — and its exit code tells the truth** (issue #468). A typo'd gate
  choice (`aprove`) printed the ✗ line and then went silent, the gate left pending — it now
  re-asks the live gate. A schema-violating agent answer did the same, even though the step was
  retryable — it now re-asks too, bounded by the same six-answer validation budget the engine
  already enforces: at the limit the run fails and the exit says so. A stalled workflow (no
  eligible steps) used to just print a line and vanish with a LIVE run behind it — it now hands
  the run back with a truthful `Workflow stalled` map (never `Prompt cancelled` — no prompt was
  ever cancelled) naming the next commands, and exits 1. Every terminal phase but `completed` now
  exits 1 — previously all four exited 0, including `failed` and `aborted`.

- **A typo at a `realm workflow run` prompt re-prompts instead of crashing the run** (issue #459).
  An answer that was not valid JSON dumped an uncaught `SyntaxError` with Node's crash footer and
  left the run wedged mid-step. It now says why (`Not valid JSON: …`) and asks again. Valid JSON
  that is not an object asks again too — `42` or a list used to be accepted and sealed into the
  run's evidence as the step's output, and `null` crashed the engine mid-step. Enter still means
  `{}`; cancelling (Ctrl-D/Ctrl-C, the #447 map) and internal errors are unchanged.

- **`realm run respond` and `realm run drain` now name an extensions failure, and
  `realm workflow test` joins the sentence too — the census is closed** (issue #466). `respond`
  and `drain --force` printed the bare resolver message with no prefix at all; `test`'s failure
  rode the generic `Error: …` fallback. All eight CLI surfaces that load project extensions now
  say `Error loading extensions:` — run, test, validate, register, watch, agent
  (#445/#451/#465), respond and drain. Batch `drain --all --force` reports it per run
  (`✗ <id>: Error loading extensions: …`) and keeps counting the runs it DID drain; an
  already-enacted gate expiry stays counted even when the finalizer pass after it fails to
  resolve. `respond`'s most common operator error — a bad run-id — is unaffected: that
  classification is decided before extensions are ever touched.

- **The workflow's own warnings now print before an extensions failure on register, validate and
  watch — and `realm agent` names that failure** (issues #463, #465). A workflow with an unknown
  key AND a broken `extensions:` module showed only `Error loading extensions: …` on register,
  validate and watch: the warning and its did-you-mean vanished, so you fixed the module, re-ran,
  and only then learned about the typo. `realm workflow run` and `realm workflow test` already
  printed the warning first; the three match them now, in the warning's own `— ignored` wording
  (no policy refused it on this path — what follows is the extensions error). On validate that
  includes the extension-free arm's orphan refusal, `Invalid: Deployment manifest at …`, which
  swallowed the same way. And `realm agent`, which printed the failure as the bare
  `Error: Cannot resolve extension module …` of its outer catch, now says
  `Error loading extensions:` like run, test, validate, register, watch, respond and drain.

- **`realm workflow register` and `realm workflow watch` now say which warning was escalated, and
  name an extensions failure as one** (issue #451). Both refused an escalated warning with
  `… has a warning escalated to an error by policy — refusing to register.` — the workflow's id,
  never the warning — the same gap `realm workflow validate` closes in this release (issue #425, above). All three now
  print the same line:
  `Invalid: 1 warning, 1 escalated to an error by policy: UNKNOWN_STEP_KEY 'dependson'`.
  Watch keeps its timestamp and a `— refusing to register.` tail, because unlike the other two it
  does not exit. And every failure out of the extensions load now reports as
  `Error loading extensions:` on register and watch, matching run and validate — a module that
  cannot be resolved, a manifest naming an export the module lacks, and the orphaned-manifest
  refusal, which register printed as a bare `Error:` and watch mislabelled `Invalid:`.

- **`realm workflow test` printed every loader warning twice** (issue #450). The CLI loaded the
  workflow and the fixture runner loaded the same file again, each printing as it went — so a
  workflow with two warnings showed four lines, above a run that then passed.
  The CLI now loads once and prints once, in the lenient channel's exact wording and still before
  any extensions failure can hide them, then hands the loaded definition to the runner through the
  new optional `RunFixtureTestsOptions.definition`. That option is public API and named here for
  that reason: direct `runFixtureTests` callers who do not pass it are completely unaffected.

- **Cancelling a dev-run prompt no longer looks like a crash** (issue #447). Pressing Ctrl-D or Ctrl-C at a
  `realm workflow run` prompt in the terminal dumped a raw Node stack over an unhandled AbortError. The run had
  always been saved — every settled step persists before the next prompt — but nothing said so,
  and a stack trace says the opposite.
  It now prints a detach map: the run id, the step it was waiting on, the run's DERIVED phase, and
  the exact next commands for that run's state — the real gate id and choices when a gate is
  waiting, `realm agent --run-id` to re-attach otherwise, and inspect alone if the run raced to
  terminal while you were deciding. The commands are chosen per state rather than listed, because
  two of those states refuse most of them.

- **Warning counts read as sentences** (issue #427). `validate --strict` and `register --strict`
  both summarised with `N warning(s)`; they now say `1 warning` or `2 warnings`.

- **`realm workflow watch` now actually watches** (issue #449). Two defects, both of them there
  since the command shipped.
  It exited about 0.6 seconds after the initial registration: the watchers were non-persistent,
  so they held nothing alive and the process simply ran out of work — while the line above still
  said "press Ctrl+C to stop". No test could see it, because under a test runner something else
  is already keeping the process alive, which is the only thing that flag decides.
  And an editor's atomic save — the vim-style write-a-temp-file-and-rename-over-it — killed the
  watch along with the inode it renamed away. That save itself could still slip through as the
  dying inode's last event, so the first one usually looked fine; every edit after it was
  invisible. One vim save left watch silently blind for the rest of the session.
  The watcher now holds the process open (Ctrl+C stops it, as always promised), watches the
  workflow file's directory so atomic saves are seen and the watch cannot die with an inode,
  coalesces each save's burst of filesystem events into one re-registration, and still refuses a
  missing workflow file at startup exactly as it did before.

- **An internal error during `validate`'s extensions pass was swallowed and mislabelled**
  (issue #445). The extension-free path has always rethrown a non-loader error so a genuine bug
  surfaces loudly rather than being reported as an invalid workflow. The extensions path did the
  opposite: it rendered anything at all as `Invalid: …`, so a crash inside realm told the author
  their file was wrong. Both paths now share one failure render, and both rethrow.

- **`realm workflow run` no longer crashes and leaves a wedged run behind when stdin is not a
  terminal** (issue #426). Dev mode prompts for every step and every gate, so a piped or scripted
  invocation had nothing to answer with: stdin hit EOF, readline closed, and the first prompt
  threw a raw Node stack trace — but only _after_ the run record had been created and its id
  printed. Every scripted call minted a `running` run nobody was driving.
  Non-TTY stdin is now refused before any run exists, with a message that names the scripted
  alternatives (`realm workflow test` for fixtures, `realm listen` / `realm agent` for the
  drives). Runs already wedged by the old behaviour are unaffected — clear them with
  `realm run purge` or `realm run abandon`.

- **A hard load error no longer swallows the warnings channel** (issue #424). Errors and warnings
  travel separately in the loader — errors accumulate and throw once, warnings ride a returned
  array — so any error threw the warnings away with the stack. A workflow with a prohibited key
  AND a mistyped one told you about the prohibition, and only about the typo after you had fixed
  the first and run again: one defect per round trip.
  `validate`, `register` and `watch` now print the full set in one pass — the warnings, with
  their did-you-mean hints, above the error that stopped the load. Exit codes are unchanged, and
  a failure with no warnings looks exactly as it did. The channel is `WorkflowError.warnings` —
  public API, named here for the same reason #450's option is: any caller catching `WorkflowError`
  directly can now read it.

- **The documented MCP tool list named a tool that does not exist, and omitted one that does**
  (issue #420). `list_runs` was documented in the protocol reference and the README and has never
  been registered anywhere — an agent reading either would call a tool that isn't there.
  `append_trace`, the real tenth tool, appeared in no document at all. Four separate places each
  claimed a different number of tools (seven, seven, nine, ten); all four now agree on the ten
  that are actually registered. The protocol reference also gains a `Connecting` section, which
  it never had.

- **`create_workflow` no longer swallows unknown top-level and `metadata` keys** (issue #419). The
  per-step sweep has warned about invented step fields since #169, but nothing above a step did:
  an unknown top-level argument and an unknown field inside `metadata` were both dropped inside
  the MCP layer before the tool's own code ran, so the response came back `ok` with no warning at
  all. The trap this most often set is `workflow_id` — the tool mints its own id, so an agent that
  chose one got a workflow registered under a different id and a `start_run` that failed
  `STATE_WORKFLOW_NOT_FOUND` with nothing anywhere to explain why. All three surfaces now warn and
  drop, `workflow_id` and misplaced metadata fields get a message that names the fix, and
  `tools/list` advertises `additionalProperties: true` where it previously claimed `false` while
  the server accepted the key and threw it away. Still never a rejection: an agent that invents a
  field is told, not blocked.

- **Every run that `realm run list --stuck` shows now says why it is there** (issue #406). Three
  finding kinds selected a run onto the list and then contributed nothing to its line: an expired
  gate, a corrupted gate record, and a grandfathered terminal record still carrying a pending
  gate. The operator was told a run was stuck and left to find the cause somewhere else.
  Each now labels its own line: `<step>=gate_expired(<disposition>)` — where the disposition is
  `abort`, `settle_default` or `finding_only`, which is what decides whether anything will enact
  itself — rendering as `<step>=gate_expired(finding_only) (realm run respond)` for the one
  disposition whose only exit is a human; `<step>=gate_corruption`; and
  `<step>=stale_gate (realm run purge)`, whose pointer mirrors the undrained-finalizer label's.
  `realm run inspect` now carries both halves — the gate id on its `Gate:` line, and the gate's
  choices on a `Choices:` line below it — the `--gate` and `--choice` arguments that pointer's
  verb needs, which no read surface a stuck operator has was printing. One respond attempt, no
  guess-and-retry.
  The other three — the kinds that never put a run on this list by themselves:
  `completed_with_failed_steps` and `structured_output_downgraded` are excluded from `--stuck`
  selection by design (#302/#316), so a label there could never be the reason a reader is looking
  at the line, and `resolved_gate_with_eligible_guard` cannot reach this surface at all — its
  producer needs a workflow definition and `list` classifies definition-free. `never_claimed_idle`
  keeps no label because it IS the listing reason, which the threshold header already states.
  One honest limit: a store record whose persisted phase diverges from its derived one can still
  select without a label, because `never_claimed_idle` reads the persisted phase (issue #432).
  Engine-written records always explain themselves — with a label, or with the threshold header.
  The `--stuck` documentation gains the label vocabulary it never had, and its selector list —
  stale by five kinds — is corrected in the same edit.

- **BREAKING — Launcher metadata stops mangling messages and recorded tool results** (issue #407).
  realm
  redacts every environment value over four characters, and package managers inject values that
  are not secrets at all. Under pnpm and yarn classic the word **"false"** was cut out of every
  message and every persisted tool result (`pnpm_config_verify_deps_before_run`,
  `YARN_WRAP_OUTPUT`); under npm, version strings matching npm's own were cut the same way; and
  path-bearing messages lost their informative half — `Require stack: [REDACTED]` told an
  operator nothing.
  Three bounded rules replace the prefix exclusion: three exact launcher keys, a public-value
  shape (booleans and dotted versions — deliberately not bare integers or IPv4, which are the
  shapes secrets take), and a value starting with `$HOME/`, which now renders
  `Require stack: [REDACTED]/packages/…` — the tail survives, the username does not. A path
  OUTSIDE home stays redacted whole, because there the username is in the tail.
  Values an author declared secret are never filtered by any of this — they redact whether they
  look public or live under home.
  Persisted evidence heals going forward. Records written by earlier releases keep the mangled
  form: the env sweep dates to v0.14.0, so mangled tool results span v0.14.0 through 0.40.0. (The
  Security entry below has a different, much narrower window — do not read them together.)

### Security

- **`qs` 6.15.2 → 6.16.0** (issue #476) — two MODERATE advisories against the installed 6.15.2:
  GHSA-4mjr-xmp4-gh2g (DoS via attacker-controlled `isBuffer`), GHSA-x5fp-wj9c-mxmx (array-limit
  bypass via bracket-key comma parsing). In-range, lockfile-only, the single deduped copy under
  `@modelcontextprotocol/sdk → express → body-parser` / `→ express`. Exposure LOW/NONE, re-derived
  end to end: realm's own runtime never imports `express` at all — the five SDK entry points its
  production code reaches (`server/mcp.js`, `server/stdio.js`, `server/streamableHttp.js` — the
  last is Hono-based, not Express — plus `client/index.js` and `client/stdio.js`) carry zero
  `express` reference between them, confirmed both by reading their full import closure and by
  importing them in isolation and inspecting what actually loaded; `express` and its `server/auth/**`
  subtree exist in the SDK only for `createMcpExpressApp`, which nothing in realm calls. And even
  where Express does run, its default `query parser` is `'simple'` (Node's own `querystring.parse`)
  — the `'extended'` setting that maps onto `qs` is never enabled anywhere in this tree, so the
  vulnerable parser is never invoked even if it were ever loaded.

- **`fast-uri` 3.1.5 → 3.1.7** (issue #471) — four HIGH advisories against the installed 3.1.5, all patched
  in 3.1.6: GHSA-5jgf-p345-68v8 (host confusion via skipped IDN canonicalization on scheme-relative
  references), GHSA-f65p-4m7j-42xc (SSRF via malformed IPv6 normalization), GHSA-fph4-wmhf-6fwf (SSRF via
  repeated hostname percent-decoding), GHSA-jqff-g426-hqxp (host confusion via percent-encoded scheme
  normalization). In-range, lockfile-only (ajv declares `^3.0.1`), the single deduped copy under
  `@modelcontextprotocol/sdk → ajv` / `ajv-formats → ajv`, plus realm core's own `ajv` — all resolve
  the one copy. Exposure LOW — the same non-consuming call
  path as the #239 and #306 fixes, re-derived against the installed ajv 8.20 and 8.18: ajv hands `$ref`
  strings to fast-uri's `parse`/`serialize`/`resolve` and uses the result only as a schema-lookup key and
  a JSON-pointer fragment; nothing reads the parsed host or authority and no network is involved.

- **A yarn-classic redaction hole is closed** (issue #407). Yarn 1.x flattens the entire
  package.json into `npm_package_*` environment variables, and 0.40.0 excluded that whole
  namespace from realm's redaction sweep by prefix. So under a yarn 1.x launch, an arbitrary
  manifest field holding a secret — `npm_package_deploy_apiKey` — was **not redacted** from error
  messages or persisted tool results. The exclusion is now a set of three exact keys, so every
  flattened field is swept again.
  `npm_lifecycle_script` also returns to the sweep: its value is author-written script text that
  can embed an inline token, and a spawn failure echoes the whole line.
  No CVE; realm-local. **The window is 0.40.0 only** — the prefix exclusion shipped in that
  release and is removed here. Exposure required a yarn 1.x launch AND a manifest field
  containing a secret AND a message or tool result echoing that value in full.

---

## [0.40.0] — 2026-08-29

Two arcs. A failing drive used to be invisible — the run read healthy while nothing was happening
— and it is now recorded, bounded, and attributed: every failure lands on the run, and no single
model request can hold a drive open indefinitely. And the loader stopped accepting input that
means nothing: five classes of key that were parsed, stored, and then ignored at runtime are now
refused with an explanation of what they would have done and where they work instead.

**Five BREAKING changes**, which a 0.x minor is allowed to carry: pre-1.0, breaking changes ship
in a minor when they are flagged here with upgrade guidance. Four of the five refuse or remove
things that never worked — the loader trio (one change carrying three refusal classes),
`timeout_seconds` on agent steps, `tool_timeout` without tools, and the dead MCP field, a removal
— five refusal classes among them, which is what the Upgrading list below counts. The fifth
(#189) is different in kind: a store-contract widening that asks STORE IMPLEMENTERS for real
work; workflow authors are untouched by it.

Read **Upgrading** below before you upgrade — four of the five refusal classes can surface only
after you have.

#### Upgrading

**Five new refusal classes, in two groups.**

DETECTABLE BEFORE YOU UPGRADE — run `realm workflow validate --strict` on the PRE-UPGRADE version:

- Unknown workflow-level or step-level keys (issue #170). They are warnings today, so `--strict`
  is what turns them into a non-zero exit you can act on.

SURFACES AT FIRST LOAD AFTER UPGRADING — the pre-upgrade `validate` says nothing about these, which
is precisely the silence each one closes:

- `preconditions` on an `execution: guard` step (issue #369)
- `tools` on a step whose workflow defines no `mcp_servers` block (issue #338)
- `timeout_seconds` on an `execution: agent` step (issue #402)
- `tool_timeout` on a step that declares no tools (issue #413)

**What is NOT re-validated, for all five:** a definition already in the workflow registry, or built
inline in code, never re-parses YAML and is untouched. An offending FILE surfaces at its next load.

**One thing to check that is not a refusal.** If any step's single model call legitimately exceeds
10 minutes, declare `llm_timeout_seconds` (or pass `--llm-timeout`) before upgrading — the new
default ceiling will otherwise abort it.

**Store implementers:** #189 widens the store contract (its entry below has the shapes); workflow
authors and YAML files are untouched by it.

### Added

- **`create_workflow` accepts `llm_timeout_seconds`** (issue #412). Every step the MCP authoring
  tool creates is `execution: agent`, so this is the key that actually bounds them: a per-attempt
  ceiling on the step's model request, applied by realm's own drive. The MCP surface and the YAML
  surface now agree on which bound an agent step can declare.

- **Every failed drive attempt is now recorded on the run** (issue #401). A failure while
  `realm agent` drives a step — a connection error, a timeout, an MCP discovery failure, a missing
  SDK, an engine throw mid-loop, a schema rejection that wedges the step — used to write NOTHING
  to the store. The console said what happened, the process exited, and the run read healthy on
  every operator surface until the 24-hour idle watchdog noticed.
  Runs now carry `drive_failures`: a ring of the five most recent failures — oldest dropped as new
  ones arrive — plus a total and a first-failed-at that do NOT reset when the ring rolls. A new `drive_failing` run-health finding
  reports the latest one. `realm run inspect` shows the class, message, elapsed and HTTP status
  where there was one; `realm run list --stuck` flags the step and class; `get_run_state` carries
  the entries verbatim.
  The finding stays quiet once the run moves on: if a sibling step settled since, or a gate
  opened, or the failing step itself has since settled, the failure is history rather than news.
  It is deliberately not exclusive with `never_claimed_idle` — past the threshold a
  failed-then-silent run trips both, because both are true.
  Recording a failure also bumps `updated_at`, so a run whose drive is dying stops looking
  untouched at the moment it stops being driven.

- **A model request can no longer hold a drive forever** (issue #401). Every request `realm agent`
  makes now runs under a ceiling. Agent steps take a new `llm_timeout_seconds:` key (per ATTEMPT,
  positive integer, a load error on any other execution kind), and `realm agent` takes a matching
  `--llm-timeout <seconds>` that fills in for steps that authored nothing; the step's own key
  wins, and 600 seconds per attempt is the default. From the per-attempt value realm derives the
  bound it enforces on one create — attempts × the per-attempt value, plus the SDK's own worst-case
  backoff, plus a 60-second download allowance — so a legitimately slow response is never killed
  for being large. With the defaults (600 s per attempt, three wire attempts) the ceiling is
  1,861,500 ms ≈ 1,861 s (~31 min).
  When the ceiling fires the drive stops and says why, in the terms of the lever you would change:
  the recorded failure is `aborted_by_budget`, carrying the derived ceiling, the elapsed time, how
  many wire attempts completed, plus the declared per-attempt value when a step or the flag set one
  — a fallback nobody chose is not reported as a declaration: when the 600 s default applied, the
  record simply carries no declared value at all. Two behaviours the
  SDKs otherwise permit are now forbidden: a response whose headers arrived but whose body never
  finishes, and unbounded sleeping on a server-directed `Retry-After`.
  **`Retry-After` is observed, never honored.** Realm reads all three forms — `retry-after-ms`, a
  numeric `Retry-After`, and an HTTP-date `Retry-After` — and records the value beside the HTTP
  status on the failure, so a rate limit is distinguishable from a hang at a glance. Realm's own
  scheduling never waits on it; the SDK beneath may, and that wait is bounded by the ceiling.
  Scheduling is not realm's drive-layer decision; disclosure is.
  **Scope, stated honestly.** The BOUND applies to realm's own providers (Anthropic, OpenAI,
  OpenAI-reasoning) driven by `realm agent`. A provider supplied through `--provider-module` gets
  the failure record like any other but not the ceiling — realm does not construct its client. The
  MCP `execute_step` path never goes through the drive and is unaffected. Streaming requests are
  not covered: realm does not stream today.
  On Anthropic requests, the SDK's `X-Stainless-Timeout` header reflects the declared per-attempt
  value in seconds (`30` for a declared 30 s; the SDK's own `600` when nothing is declared — as it
  already did). The OpenAI SDK does not emit this header for realm's client-level timeout; the
  bound is enforced identically there, just not wire-visible.

- **Loader diagnostics now tell you which line** (issue #392). An unknown-key warning names the
  line the key sits on — `unknown key 'dependson' (line 14) — ignored (did you mean 'depends_on'?)`
  — and every step-scoped loader error ends with the line of its own step (with one refinement in
  this same release: the nine key-prohibition errors — the six upgraded in this release plus the
  three that already carried the form, see the #417 entry below — now name the offending KEY's line
  where it resolves, falling back to the step's). For agents the
  structured warnings channel carries the full range as data: `line`, `column`, `endLine`,
  `endColumn`, all 1-based, so an edit can be applied without parsing it back out of the prose.
  All four are present together or absent together, never partially.
  **A position is omitted rather than approximated.** Where a key cannot be placed exactly the
  fields are absent and the message reads exactly as it did before — a wrong line number sends an
  author confidently to the wrong place, which is worse than sending them nowhere. Two shapes
  resolve to absent by design: a mapping the parser cannot pair key-for-key (a merge key, for
  instance), and steps generated by `use_template`, whose keys are synthesized and exist at no line
  in the file. `create_workflow` diagnostics never carry positions at all, permanently — it builds
  definitions from structured arguments and there is no source text to point into.
  **Workflow-scoped errors do not carry lines in this version** — a dependency cycle, a
  missing required field (whose key is by definition not in the file), a bad `services` entry.
  That is a deliberate cut, not an oversight.
  No new dependency: the map is built by the parser already in use, during the parse the loader
  already performs.

### Changed

- **Loader refusals explain themselves, and point at the key rather than the step** (issue #417).
  Six prohibition messages — `on_outcome`, `abort_unless`, `abort_message`, `agent_profile`,
  `llm_timeout_seconds`, `idempotent` — said only that a key was not valid on that kind of step.
  They now also say what the key would have DONE, traced to its actual consumer, and where it
  works instead: an author who writes `llm_timeout_seconds` on an auto step is told that its
  dispatch is bounded by `timeout_seconds`, rather than being left to search.
  **Positions moved from the step to the key.** These errors, and the three that already carried
  four clauses, now name the offending key's own line. On a long step that is the difference
  between being sent to the field and being sent to the declaration twenty lines above it. Where
  the position cannot be resolved the message falls back to the step's line, and then to no
  position at all — a wrong line number sends an author confidently to the wrong place.
  **`realm workflow validate` and `realm workflow watch` no longer print "Invalid" twice.** The
  loader's message already begins `Invalid workflow:`; the added prefix is now suppressed where it
  would repeat.
  Behaviour is unchanged: the same shapes are refused, in the same order, and the count of errors
  a file produces is identical. Anything parsing exact message strings will see different text.

- **BREAKING — `tool_timeout` on a step with no `tools` is now a load error** (issue #413).
  The key bounds one tool call inside the agentic loop, and a step with no tools never enters that
  loop — so it sat there bounding nothing while its author believed tool calls were capped. An
  empty list counts as no tools, because that is exactly what it is at runtime: realm's drive gates
  the tools path on a non-empty list.
  The error names the remedy in the author's own terms — declare a tool, or drop the key — and
  states the runtime fact it rests on: in realm's own drive each tool call is capped at
  `tool_timeout` seconds, defaulting to 30. A step driven by an external agent makes its own tool
  calls and was never covered either way.
  The predicate keys on `tools`, never on execution kind, so the day `tools` becomes legal
  somewhere new this follows it without another change.
  **Scope: the YAML loader** — every path that loads a workflow file. A definition already in the
  registry, or passed inline, is not re-validated, so an offender surfaces at its next load rather
  than on upgrade. **There is no pre-upgrade detection**: `validate` on the PRE-UPGRADE version accepts the shape,
  which is the silence this closes. The one workflow in realm's own examples, fixtures and scaffold
  that uses the key declares tools alongside both steps that use it, and is unaffected.

- **BREAKING — `create_workflow` no longer accepts `timeout_seconds`, and `expected_timeout` is
  gone from the next-action envelope** (issue #412). Two halves of one falsity.
  The authoring half: `create_workflow` mints every step as `execution: agent`, where nothing has
  ever enforced `timeout_seconds` — the same shape the loader now refuses (#402). An agent that
  still sends it gets the workflow it asked for, the field dropped, and a targeted warning naming
  the replacement; it is never an error, because this tool stays lenient for agents by design.
  The envelope half: the `expected_timeout` display claimed a time bound on next-actions whose
  instructed action was never bounded by it — on an agent step nothing enforces the key, and on a
  handler step the NextAction tells the reader to call the handler themselves, outside anything
  the engine wraps. Deleted rather than scoped: there is no surface it reaches where it was true.
  MCP consumers reading `expected_timeout` will no longer find it. Nothing else in the envelope
  changes.

- **BREAKING — `timeout_seconds` on an `execution: agent` step is now a load error** (issue #402).
  Nothing ever enforced it there: the engine only wraps `execution: auto` dispatch in a timeout,
  and agent dispatch is never wrapped at all. Worse than inert, it was actively misleading — the
  engine minted an `expected_timeout` display from the value into the NextAction the driving agent
  reads, so the one reader who would act on the bound was told a bound existed while nothing
  enforced it. The error names the two bounds that DO exist: in realm's own drive the model
  request is bounded by `llm_timeout_seconds` (or `--llm-timeout`) and tool calls by
  `tool_timeout`; a step driven by an external agent gets neither.
  `execution: auto` (enforced) and `execution: finalizer` (drain lease + handler bound) are
  unaffected; `execution: guard` already rejected the key.
  **Scope: the YAML loader** — every path that loads a workflow file, including `realm run`,
  `realm agent` and `realm listen`. A definition already in the registry, or one passed inline, is
  not re-validated, so an offending workflow surfaces at its next load rather than on upgrade.
  **There is no pre-upgrade detection.** `validate --strict` on the PRE-UPGRADE version emits nothing
  for this shape — that silence is the bug this closes — so an author cannot check ahead of time;
  offenders appear at first load after upgrading. No workflow in realm's own examples, fixtures and
  scaffold carries the key on an agent step. The `create_workflow` MCP tool bypasses the loader; as
  of this release it drops the key with a warning naming the replacement instead of accepting it
  silently (#412, above).

- **A transient LLM failure that used to be rescued by a silent second attempt now surfaces as a
  recorded drive failure** (issue #401). The retry that swallowed the first error is retired — it
  is precisely what made a failing drive invisible: it hid failures from the record, and whether it
  ever rescued a run was not measurable.
  **A drive now STOPS on its first recorded failure** — the silent second attempt is gone.
  For a run whose workflow is REGISTERED, re-attaching with `realm agent --run-id <id>` is the
  retry, and now the record says why it was needed. A run created from a file without `--register`
  cannot be re-attached at all (the definition was never persisted, and `--run-id` is mutually
  exclusive with `--workflow`); the attach now says so and names the fix instead of failing with a
  bare "Workflow not found". Closing that gap properly is #410.
  Under `realm listen`, a failed drive is NOT retried by the listener; the run surfaces as
  `drive_failing` (`list --stuck`, run-health) until an operator or supervisor re-attaches.

- **Providers throw instead of calling `process.exit`** (issue #401). A missing optional SDK used
  to end the process before any catch could record why the drive failed. It now throws, so the
  failure reaches a chokepoint and is written down.

- **BREAKING — stores report their own bytes, and purge prints what they report** (issue #189).
  `PerRunArtifactStore.deleteAllForRun`, `TraceBufferStore.deleteAllForRun` and
  `TraceBufferStore.deleteAllForRunFenced` now resolve to an `ArtifactDeletionReport`
  (`{ bytes_deleted }`) instead of `void`, and every `PerRunArtifactStore` must implement a new
  required `statAllForRun(runId, dirEntries?) → { bytes }`. `FailedAttemptStoreLike` rides the
  widening automatically, being a `Pick` of the class. An external store must update; the
  conformance TCK enforces the report shape, so a store that returns nothing fails its laws rather
  than silently reporting zeroes.
  **What this fixes for operators.** `realm run purge` used to estimate bytes by scanning the runs
  directory for filenames containing the run id — one component reading another's private file
  layout. It could not see the content-addressed idempotency pointer at all (its own docstring
  conceded the under-count), and the "freed" line after a purge simply re-printed that estimate, so
  the preview and the receipt were the same guess made twice. Both figures now come from the stores
  themselves, and a new conformance law binds them: **on an unchanged run, the preview equals the
  receipt.**
  A stat that cannot read an artifact now makes `realm run purge` abort, deleting nothing, rather
  than quietly counting it as zero — the posture `realm run gc` already takes.
  **Partial frees are disclosed.** When a run is refused after earlier stores already deleted real
  bytes, that run's own line says how much was freed before the refusal. The headline "freed" figure
  stays purged-runs-only, so it is a floor under partial failure rather than a number that drifts
  with them.

- **BREAKING — three classes of silently-accepted, meaningless input are now load errors.** Each one
  was accepted by the loader and then meant nothing at runtime, which is the worst of both: the
  workflow looked like it said something and behaved as if it had not.

  - **An unrecognized workflow-level or step-level key is refused** by `realm workflow validate`,
    `register`, and `watch` (issue #170 — the hard-reject its own docs promised for the next major).
    The message names the key and suggests the intended one when it is a near match, so the fix is
    one edit. `--strict` is no longer needed for this class. **Remediation:** correct the key, or
    delete it.
  - **`preconditions` on an `execution: guard` step is refused** (issue #369). A guard's execution
    evaluates only `abort_unless`, so a precondition declared on one was never evaluated — the run
    looked guarded while the declared check never ran. **Remediation:** move the condition into
    `abort_unless`. Whether guards gain a live condition surface of their own is an open design
    question (issue #366); admitting it later would not affect workflows written today.
  - **A step that declares `tools` when the workflow defines no `mcp_servers` block is refused**
    (issue #338). No drive can offer tools with no server to offer them from, so the declaration
    could never be satisfied — and every disclosure the loader had for tools lived inside the
    server-block check that this shape never reached. **Remediation:** define an `mcp_servers`
    block, or remove the `tools` declaration. An empty `tools: []` declares nothing and is
    unaffected.

  **The three do not refuse in the same places, and the difference matters when you upgrade.** The
  unknown-key refusal is BOUNDARY-GATED: `realm run`, `realm agent`, and `realm listen` still load
  leniently, so a workflow already deployed with an unknown key keeps running and keeps printing its
  warning. The guard-precondition and tools-without-servers refusals are loader-level errors — they
  refuse at **every YAML load path**, execution included. Definitions that never re-parse YAML
  (anything already in the workflow registry, or built inline in code) are not re-validated and are
  untouched by all three.

  **Before upgrading**, run `realm workflow validate --strict` against your workflows on the
  PRE-UPGRADE version to find unknown-key offenders while they are still warnings. The
  guard-precondition and tools-without-servers shapes emit nothing on the pre-upgrade version and
  surface at first load after upgrading. After upgrading, plain `validate` refuses all three.

  Neither of the two loader-level classes has any occurrence — not in the
  examples, the fixtures, or the scaffold. The guard declaration is never evaluated, and the
  tools-without-servers declaration is unsatisfiable by construction. But a deployed workflow FILE in
  that second shape runs today, with its tools silently never offered, and after this change it will
  refuse to load.

### Fixed

- **A tool call that fails politely is now recorded as a failure** (issue #345). MCP lets a tool
  report its own error by RETURNING a result with `isError: true` rather than by throwing. realm
  recorded those as successes: the `ToolCallRecord` carried no `error` field and the failure text
  sat inside `result`, where nothing looked for it. The record type's own documentation said the
  opposite, `realm run inspect` showed the call as unremarkable, and anything counting tool
  reliability read the failure as a success.
  The record now carries `error` for both failure classes — a thrown error and a returned
  `isError` — with `result` still holding the full serialized payload, because evidence is never
  discarded to tidy a record. **What the model sees is unchanged**: how a failing tool is reported
  back into the conversation is a separate decision this fix does not touch.
  **Consequence worth knowing before you compare numbers:** tool-reliability measurements
  (issues #344 and #347) now read this class honestly, and records written by earlier versions
  under-report failures. Records are append-only and are not migrated — this entry is the
  version-keyed disclosure, so any measurement spanning this release has to segment on it.

- **Error messages no longer redact npm's own manifest metadata** (issue #407). `sanitizeError`
  builds its redaction set from every environment value longer than four characters, which under
  an npm launch includes `npm_package_name` — so a message containing the product's own name
  shipped as `[REDACTED] …`. Provider errors and sanitized tool results in persisted evidence
  both carried the mangled form.
  `npm_package_*` (except `npm_package_config_*`) and `npm_lifecycle_*` are now excluded, because
  they are public manifest metadata. `npm_package_config_*` and `npm_config_*` deliberately stay
  redacted — a `config` block is author-written and can carry a secret.
  Records written by earlier versions may carry the mangled form; they are not migrated. The
  remainder of the launcher-metadata audit stays open on #407.

---

## [0.39.0] — 2026-08-21

### Added

- **Operator rulings on a seal are now visible where operators look** (issue #367). `realm run
inspect` renders a `Ruled: <who> at <when> (was <arm>)` line, with the ruling's reason verbatim
  when it carries one, and marks a classifier-recovered seal as such. `get_run_state` gains
  `sealed_by_adjudicated` (the whole ruling, field for field), `sealed_by_classified`, and
  `sealed_by_step` — each key absent, never null, when its field is absent. `sealed_by_step` is
  withheld on `complete`/`step_failure` seals even when the record carries a step: there the step
  is whichever one settled last, and an agent would read it as the culprit of a run that may have
  failed in several places. `by` remains a recorded claim of identity, not a verified one.
  Until now a ruling was recorded and then invisible — an operator could adjudicate a run and have
  no way to see that they had, short of exporting the record.
- **A `SealedBy` field can no longer ship without a read surface or a written waiver** — the
  standard is now a test. A disclosure-parity guard in each surface package fails to COMPILE when a
  field is added to the type and not routed, and the assertion lives inside the routing entry, so
  routing a field as "rendered" without asserting it is not possible either. A waiver needs a
  reason a reader can weigh; an empty one fails at runtime. This class — provenance recorded, never
  shown — was found by walking an operator's journey by hand, and now needs no walk to be caught.
- **`realm run migrate --stamp-seals`** — writes down the seal arm that every legacy terminal run
  has always meant (issue #367). Records written before the seal substrate carry no `sealed_by`;
  the engine already recovers their arm on every read wherever one is recoverable, and the rest
  still derive correctly from the legacy ladder, so they are correct without this. What the
  command adds is materialisation: the arm becomes visible to external readers, and the run's phase
  on disk catches up with what the engine derives — including the startup deaths that used to file
  themselves as "abandoned" and are really failures.
  It is a dry run unless you pass `--force`, and it refuses to guess: a record it cannot classify
  is printed and left alone, and a record whose recorded arm CONTRADICTS its own prose or markers
  is printed for you to adjudicate and never rewritten. Neither is a command failure: both exit 0,
  and `--detailed-exitcode` turns it into a three-way (0 clean, 1 the command failed, 2 residue
  remains). A record you have ruled on stops appearing in the sweep.
  **It preserves `updated_at` on every record it touches, and that is the whole reason it exists.**
  Stamping is not activity. `realm run gc --heal` materialises the same phases but resets the
  retention clock on everything it rewrites — so run the migration FIRST if those clocks matter.
  The heal note now says so, rather than promising a command that did not exist yet.
- `RunStore.stampSeal` — the optional, dormant verb the migration writes through. A store that
  does not implement it is refused with a pointer to its own tooling rather than silently doing
  nothing. Version bumps so a stale writer loses its compare-and-swap instead of erasing the stamp;
  `updated_at` does not. Six new conformance laws bind any store that declares it.

- The loader now REJECTS a failure condition that can never be true (issue #362). Writing
  `when: ['$settlement.extract.failed == true']` on a step that depends on `extract` reads exactly
  like "run this when extract fails" — and it never runs, because the trigger gate is evaluated
  before the condition and the default `all_success` requires `extract` NOT to have failed. The run
  record then blames `trigger_rule_unsatisfiable` and names the rule, never the condition, so the
  diagnosis points away from the mistake. Such a workflow **no longer loads**: the error names the
  step, the surface, the condition verbatim, the effective rule (saying "default" when it was
  omitted, since that omission is the whole bug), what actually happens at runtime on that
  particular surface, and the trigger rules that would genuinely run the step — computed for that
  step, since `all_failed` is a valid remedy at one dependency and a trap at two. Guards get a
  different message: they cannot declare a trigger rule at all, so the remedy there is an
  `execution: finalizer` step rather than a rule change.
  Scope is deliberately narrow: only the exactly-decidable case (`all_success`/`none_failed` with
  the exact `$settlement.<dep>.failed` shape, where the dependency is declared). The subtler
  `one_success`-at-one-dependency case and the `== false` mirror are tracked separately.
  **Asymmetry worth knowing:** file-loaded paths (`run`, `agent`, `listen`, `register`, `validate`)
  now hard-fail on this shape, while an already-registered workflow is read back without
  re-validation. That is safe here only because `.failed` itself shipped in v0.38.0 the same day —
  no stored workflow can carry the shape yet.

### Changed

- **BREAKING (`@sensigo/realm`): a run now RECORDS which arm of the engine sealed it, and every
  judgement about the run derives from that fact** (issue #367, part 1 — the substrate).
  Until now realm's most important fact — did this run succeed — was not in the record. Two runs
  identical in every field except `terminal_reason` derived opposite phases, because the oracle was
  the English sentence `'Workflow completed.'`. That is why a startup death filed itself as
  "abandoned" (issue #372), and why the answer could move when nothing about the run had.
  Every terminal write now carries `sealed_by: { arm }` — one value per seal site, from a closed,
  APPEND-ONLY vocabulary of 13 — and `run_phase` derives from it ahead of the markers and the prose.
  Records written before this keep working forever: a permanent read-path classifier recovers their
  arm, so correctness never depends on a migration having run.
  Three things enforce it, because the type system cannot: the store boundary REFUSES a fresh seal
  with no arm, a resume that keeps one, a terminal rewrite that drops one, an unknown arm, a stamp
  that contradicts the record's own markers (unless the write carries an adjudication), and — once
  written — any unlawful rewrite of the arm itself (**six** new `STATE_SEAL_*` error codes, all
  throwing). That last one, `STATE_SEAL_REWRITTEN`,
  closes the case that was still open: a plain update could quietly re-attribute what sealed a run,
  dropping the provenance and resetting the retention clock with nothing refusing it.
  **The lawful exception ships with it, day one:** an adjudication write carrying FRESH truthful
  provenance — who ruled, when, and which arm it overwrote — is accepted, and a ruling that
  misnames what it overwrote is refused exactly as hard as one carrying no provenance at all.
  Changing an arm requires a new ruling; re-using a previous one's provenance is a rewrite. On a
  parked record the classifier could never place, `previous_arm: null` is the truthful first-stamp
  form — and only on a record that was already terminal.
  **A ruling supersedes the record's own prose.** The coherence check is skipped once a seal
  carries one, permanently, because that check exists to catch SILENT drift and a ruling is loud,
  attributed and erase-proof while terminal. The prose is never rewritten to match: it stays as
  historical evidence, and the ruling resolves the disagreement without falsifying it.
  A ruling is record-level provenance and no read surface renders it yet — `export` carries it
  verbatim; surfacing it in `inspect`/`get_run_state`/`list` rides a later increment.
  And `realm resume` now DISCLOSES a ruling it discards. Resuming a run voids its seal, and the
  ruling goes with it — which is correct, since the sealed state the operator ruled on no longer
  exists — but it used to happen in silence while every voided finalizer and stripped zombie gate
  got a line.
  The operator verb that will write rulings is still to come; publishing the contract now means the
  seal-immutability law never has to be loosened under implementations already built against it.
  The published TCK gains a law family per refusal — five of them — plus a round-trip law, so a
  store that silently drops the field fails conformance before it ships. (Coherence has NO law
  family: it is enforced at the reference boundary, not published as a contract external stores are
  held to.) And `get_run_state` and
  `realm run inspect` now show the arm — `inspect` also shows the run's one-line cause for the
  first time.
  Export bundles are now `realm_export_version: 4`; in a v3 bundle the absence of `sealed_by` was
  three-way ambiguous.
  **Read before running `realm run gc --heal` after upgrading**: heal rewrites records whose
  derived phase moved, and each rewrite resets `updated_at` — the clock retention reads. The
  stamp-seals migration is `realm run migrate --stamp-seals`, in this same release (see Added):
  run it first, and `--heal` has nothing left to rewrite.
  `@sensigo/realm-testing` grows its published conformance suites in step; see that package's
  README for what a custom store must now declare and refuse.

### Fixed

- The docs and code comments describing the `completed_with_failed_steps` finalizer trigger
  claimed it shared "ONE predicate" with the run-health finding of the same name. It does not: the
  two test the same predicate SHAPE at different moments — the trigger at seal time, the finding at
  read time on the final record — and they diverge on a real population, because a finalizer's own
  failure joins `failed_steps` after the seal has already minted. A run that completes clean and
  whose finalizer then fails is reported by the finding and was never seen by the trigger. The
  affected passages now describe the as-built two-moment evaluation and name the divergence; the
  divergence itself is tracked at #374. No behaviour changed.
- **`realm run cleanup` could kill a run somebody was answering** (issue #367). Its
  skip-what's-waiting check read the run's PERSISTED phase label, so a record whose label had gone
  stale while a human was genuinely mid-gate got swept — sealed abandoned with the open gate still
  on it, which is the same zombie shape issue #282 closed, freshly minted. It now derives the phase
  and checks the gate directly, matching what `realm run abandon` has always done. The stale-label
  population is exactly what `gc --heal` exists for, so running cleanup before heal was an ordinary
  way to hit this.
- `realm run cleanup` now names the runs it abandoned and carries the same kill advisory its
  sibling commands do, instead of printing only a count.
- `realm run gc --heal`'s retention-clock warning now prints on every branch. It shipped inside the
  nothing-to-heal branch — printed only when nothing was at stake, and silent in the `--force`
  branch that actually resets the clocks it warns about.
- `realm run gc --heal`'s conflict-skip line no longer claims a concurrent writer "heals them too".
  That is true when another write moved the record, and false when a lock is merely held and
  nothing was written; the wording now covers both.
- Abandoning an already-abandoned run says so on both surfaces, instead of replying exactly as if
  it had just killed a live run.

- A run that ends with several failures now says so, instead of blaming one of them (issue #373).
  `terminal_reason` named whichever step settled LAST — so the same two failures produced a
  different named culprit depending on the order they finished in, and under real concurrency the
  lock race picked it. The sentence now leads with the count and lists every failed step, deduped
  and sorted lexically, each with its own message read verbatim from that step's evidence:
  `2 steps failed: fail_a ("..."), fail_b ("...").` A step with no recorded message appears as a
  bare name — never fabricated. Long output is capped (120 characters per message, 1024 for the
  whole sentence, each ending in `...`), and the count always survives truncation.
  The sentence also **re-renders when a finalizer's own failure joins the record**. A finalizer
  runs after the seal, so its failure used to land in `failed_steps` beside a sentence that had
  already been written and could no longer see it — a run could hold three failed steps while its
  cause line named one. Both the guard `resolution_error` seal and the legacy dormancy path get the
  same treatment, and the two layers emit byte-identical sentences.
  **A run with exactly ONE failure is unchanged**, including the wording of the guard sentence — the
  single-failure shape was never the bug.

- Two documentation defects shipped in v0.38.0, both corrected loudly. The absence test
  (`failed == null`) was documented surface-agnostically; it is **`when`-only** —
  `preconditions` and `abort_unless` use an evaluator with no `null` literal, so the right-hand
  side becomes the string `'null'`, which never matches: on `preconditions` the step never settles
  and the run wedges, on `abort_unless` the guard aborts every run. And the multi-dependency
  routing example recommended "use `all_done` (or `all_failed`)" — `all_failed` requires EVERY
  dependency to fail, so on that two-dependency example it would not have fired when only one
  failed, and the compensation would still never have run.

---

## [0.38.0] — 2026-08-17

### Added

- `$settlement.<step>.failed` — a cleanup step can now see WHICH steps failed (issue #305). The
  marker is a plain boolean beside the existing settlement fields, and it closes a real gap: a
  finalizer HANDLER previously received `{settled_by_default, validation_rejections}` per step and
  no failure status at all, so a run that sealed complete while carrying failed steps gave its
  cleanup nothing to branch on. Finalizers read it as
  `ctx.resources['$settlement'][<step>].failed` in handler code — `when`/`depends_on`/`input_map`
  are refused on `execution: finalizer`, so branching is imperative there today (issue #360 tracks
  widening that). Ordinary steps additionally gain declarative routing:
  `when: ['$settlement.extract.failed == true']` on a multi-dependency step, which is the marker's
  real increment over `trigger_rule: one_failed` — knowing which dependency failed, not merely that
  one did. Such a step needs `trigger_rule: all_done`, since the default `all_success` marks it
  unsatisfiable before the condition is ever evaluated; the docs say so.
  Deliberately STATUS only — no messages, no causes. Per-unit status is the field's in-band floor;
  failure detail in a declarative payload is shipped by no surveyed orchestrator, and it would fork
  the truth away from the append-only run record. Detail stays in `realm run inspect`.

### Fixed

- Unknown `$`-directives in an `input_map` no longer resolve silently to garbage (issue #287). A
  key like `{ $template: "…" }` — a directive that has never existed — was accepted at load, then
  resolved as a context path yielding `undefined`, and finally dropped by the adapter's type guard,
  so the step reported success with the param effectively unset. In production this ran an Airtable
  query **unfiltered** for five weeks and corrupted 907 downstream records while every layer looked
  healthy. Three layers now close it: the loader rejects an unknown `$`-key (naming the step, the
  param path, the key, the supported set, and the fix, with a did-you-mean for near misses); the
  runtime refuses it as a loud attributed step failure (`INPUT_MAP_UNKNOWN_DIRECTIVE`), which is
  what catches workflows registered before this shipped; and `$literal` with sibling keys — which
  previously fell through and resolved the literal's own value as a path — is refused at both.
- Adapter scalar params that are **present but mistyped** now raise `ADAPTER_VALIDATION_FAILED`
  naming the adapter, operation, param, expected type and found type, instead of being silently
  omitted (issue #287). Ten sites across the Airtable, Notion and Gorgias adapters read params
  through a shared helper that generalizes the discipline the Gorgias list params already used. An
  absent, `null`, or `undefined` param is still simply omitted — unresolved optional `input_map`
  paths arrive that way routinely — and Slack's `text` keeps its required-param contract unchanged.
  A source-sweep test keeps the class dead: it fails on any new bare `typeof params[…]` guard in an
  adapter. **Honest boundary:** that kills the scalar-typeof drop class only; two `Array.isArray`
  drops (Airtable's `fields` and `sort`) remain and are tracked separately.

### Changed

- Workflows **already registered** that carry an unknown `$`-directive in an `input_map` now FAIL
  LOUDLY at execution rather than running with a silently-broken param. This is deliberate: such a
  workflow was already producing wrong results, and a stored definition re-executes that on every
  run. Recommended sequence after upgrading: run `realm validate` against every workflow you still
  have the source for — that is now a free fleet-wide detector — then resume runs. Be aware that
  `realm validate` is file-based: a workflow registered without its YAML retained cannot be checked
  ahead of time and will instead surface at its first execution via the runtime refusal.

---

## [0.37.0] — 2026-08-16

### Added

- OpenAI structured-output parity — the TOOL-ARGUMENTS dimension, completing issue #313. A
  strict-declared tools step driven by `--provider openai` now sends grammar-constrained ARGUMENTS
  per tool: eligible tools carry `strict` on OpenAI's wire, assessed under the OpenAI profile, and
  ineligible ones ride unconstrained in the same request (mixing is legal). There is no budget walk
  on this provider — OpenAI publishes no strict-tool or optional cap (128 strict tools in one
  request were executed successfully), so every eligible tool is marked; `budget_excluded` is an
  Anthropic-only outcome. A compat endpoint without `--strict-base-url` reports `compat_endpoint`
  per tool, and a tools-fork 400 drops strict, retries the turn once, and records the drop with the
  provider's own `api_param`/`api_code`. A new conformance suite makes the capability a checked
  promise rather than a claim: every provider declaring `toolArgsStrict` must provably place it on
  the wire, and a provider added without a table row fails the suite.
  **Measured yield, corpus-qualified** (262 tools across 17 public MCP servers, both profiles run
  against the same corpus): **5.3% (14/262) strict-attachable as written under OpenAI's rules, vs
  20.6% (54/262) under Anthropic's** — the difference is not ecosystem drift but OpenAI's stricter
  structural requirement, since all 40 profile flips are Anthropic-pass→OpenAI-fail and every one
  of them is `not_all_required`. The entire OpenAI fail mass is structural: a missing explicit
  `additionalProperties: false` (82.3% of ineligibles) and properties outside `required` (68.1%),
  with **zero** keyword failures and **zero** cap failures. GitHub's own 116-tool server: 0% under
  both. On the subset shaped like the original #311 corpus the earlier 8.8% figure reproduces
  (9.7%, playwright having grown 20→24 tools). Injecting `additionalProperties: false` alone would
  lift Anthropic to 77.1% but OpenAI only to 35.5% — the all-required rule is an independent second
  barrier, which is why no transform ships.
- OpenAI structured-output parity — the OUTPUT dimension (issue #313). A `structured_output: strict`
  step driven by `--provider openai` is now genuinely grammar-enforced via Chat Completions
  `response_format: json_schema` (with `strict` always explicit — omitting it is a silent
  non-enforcement mode, not a neutral default), where it previously fell back to prompt-only JSON.
  Schemas are assessed against an OpenAI-specific rule profile built from executed probes, because
  the two providers disagree in both directions: OpenAI accepts and enforces `minLength`/`pattern`/
  numeric bounds and supports recursion, but requires EVERY property to be in `required` and rejects
  `allOf`/`not`/`dependent*`/`if-then-else` outright. The sanctioned fix for optional fields —
  keeping them required and widening to a null union — ships with its measured behaviour rather than
  reassurance: over 24 real inputs a load-bearing field stayed filled 24/24 while a low-salience one
  shifted to null 21/24, so consumers must treat null as equivalent to absent.
  Also: `--strict-base-url`, an author attestation that an OpenAI-compatible `--base-url` endpoint
  actually enforces strict (without it, strict is never sent there and every attempt records the new
  `compat_endpoint` disclosure, which the run-health downgrade finding includes); a `provider` field
  on every attempt's evidence, naming `anthropic`/`openai`/`openai-reasoning`/`module:<name>`; the
  provider's own `api_param`/`api_code` captured verbatim beside `api_message`; and a drive-time
  stderr nudge that prints the remediation when a strict-declared step is downgraded or caveated —
  which fires on Anthropic drives too, where such steps were previously silent.
  **Tool-call ARGUMENTS on OpenAI are unchanged in this release** and still report
  `provider_unsupported` per tool — accurate, since that wire path still ignores the per-tool
  marker. Parity for that dimension lands in the follow-up PR (now shipped — see the tool-arguments
  entry above).

### Changed

- The per-tool `provider_unsupported` disclosure now names third-party `--provider-module` providers
  specifically (issue #313). Both in-repo tool-capable providers place the per-tool strict marker on
  their own wire, so on OpenAI a tool that rides unconstrained now reports the real reason — its own
  eligibility verdict, or `compat_endpoint` — instead of "this provider doesn't support it".

### Fixed

- Per-tool strict evidence no longer claims wire placement on providers that cannot deliver it
  (issue #311, ahead of #313). Strict tool-call arguments shipped gated only on the step's
  declaration, so a strict-declared tools step driven by any provider other than Anthropic
  recorded `tool_args[].strict_sent: true` while that provider's wire builder ignored the marker
  entirely — evidence asserting realm had placed strict on a request where it had not. Per-tool
  strict is now gated on a new, conservative-by-default provider capability (`toolArgsStrict`,
  declared only by `AnthropicProvider`): a provider that cannot consume the marker gets no
  marking, no re-sorting, no eligibility assessment, and an honest `provider_unsupported` entry
  per declared tool. Anthropic behaviour is unchanged.

---

## [0.36.0] — 2026-08-16

### Added

- `structured_output: strict` is now accepted on agent steps that declare `tools`, where it constrains
  the **tool-call arguments** realm's model passes to each MCP tool (issue #311). Strict is assessed and
  attached **per tool, only where the tool's published schema is compliant as written** — realm never
  rewrites a third-party schema — with non-compliant tools riding unconstrained in the same request, and
  a declared-order budget walk honouring Anthropic's 20-strict-tool / 24-summed-optional limits. The
  step's own output is unaffected: it stays post-hoc validated (L1) and continues to disclose
  `unsupported_context_tools`, which is now an output-dimension statement rather than "strict was
  unavailable". Evidence gains a per-tool `tool_args` block (which tools carried strict, which were
  skipped and why, and any mid-attempt 400/503 drop), and the `structured_output_downgraded` run-health
  finding gains exactly one dimension-marked reason, `tool_args:api_rejected_schema`.
  **Honest yield:** measured against 238 real tools across 14 public MCP servers, only **8.8%** are
  strict-attachable as written today — **0.5%** excluding one server whose pass is an accident of its
  schema converter's defaults (GitHub's 116-tool server: 0%). The near-universal blocker is a missing
  explicit `additionalProperties: false`, which is the publishing server's to fix, not yours. This
  ships as an evidence-first capability whose ceiling rises as upstream schemas improve (issue #344);
  on most servers today, opting in will attach strict to few or no tools — and will say so per tool.

### Changed

- `realm listen`'s webhook dedup store default base directory now resolves via `homedir()` instead of
  a bare `process.env['HOME'] ?? '.'` check (issue #332) — matches the house pattern every other store
  default uses, resolves correctly on Windows (`HOME` is POSIX-only), and never silently falls back to
  writing under the current working directory when `HOME` is unset.
- A strict-declared, tools-bearing agent step now discloses `unsupported_context_tools` instead of the
  engine's synthesized `external_agent` stamp (issue #332) — `external_agent` claims realm made no
  request at all, which was never true for a step realm's own agent drove via the tools path; this is a
  disclosure change, not a wording change: such runs now newly appear in the `structured_output_downgraded`
  run-health finding, where they were previously invisible (`external_agent` is that finding's
  load-bearing exclusion). A watchdog that saw these runs as clean will now see the downgrade.

---

## [0.35.0] — 2026-08-14

### Added

- `realm run gc --heal` (issue #293): an opt-in, one-shot pass that rewrites grandfathered run records
  whose persisted `run_phase` disagrees with the phase re-derived today — a no-op rewrite through the
  store's own versioned write, safe at any age, composable with the existing temp/orphan-artifact
  sweeps.
- A run-health finding class (`structured_output_downgraded`, issue #316): one aggregated finding per
  run disclosing every step that declared `structured_output: strict` but ran without it — informational
  only, visible on live runs via `get_run_state`/`list --stuck` (excluded from stuck selection) and on
  terminal runs via `realm run inspect`.

### Changed

- `@sensigo/realm` drops its unused `dotenv` dependency (issue #327) — nothing in core's source imports it;
  the real consumer is `@sensigo/realm-cli`, which already declares its own. Behavior-neutral for consumers.

### Fixed

- `JsonFileStore` and `JsonFileReplayStore` (issue #285) now resolve their default `~/.realm/{runs,replays}`
  directory at construction time instead of module load, matching `JsonWorkflowStore`'s existing pattern —
  a store constructed after `$HOME` changes now sees the new value.
- `@sensigo/realm-mcp` (issue #327) now declares its own `proper-lockfile` dependency instead of relying on
  npm's hoisting of `@sensigo/realm`'s copy — a phantom dependency is a latent crash under any installer
  that doesn't hoist (e.g. strict/isolated installs).
- A late `submit_human_response` on a terminal run, in the rare concurrent-settlement race window
  (issue #319), now gets an honest terminal disclosure instead of a generic internal-error answer.

---

## [0.34.0] — 2026-08-12

### Added

- A run-health finding class (`completed_with_failed_steps`): a run that seals `completed` while still carrying
  `failed_steps` (designed recovery behavior) is now disclosed on CLI surfaces (`realm run inspect`), informational
  only — never a warning or a `--stuck` selection.
- `get_run_state` now echoes the run's own `terminal_reason` verbatim when present.
- A new, author-opt-in finalizer trigger, `completed_with_failed_steps`: fires in addition to `complete`/`always`
  on a `complete` seal that still carries `failed_steps`. Combine it with `fail` in the existing array form to
  cover both shapes with one finalizer: `on_outcome: [fail, completed_with_failed_steps]`.
- `abandon` now carries an explicit, unconditional advisory — "abandon is a kill — declared finalizers (if any)
  did NOT run; `abort` is the graceful path" — on the `abandon_run` MCP tool's response (`note`) and on
  `realm run abandon`'s success output. The behavior itself (abandon runs no finalizers) is unchanged; this
  documents and surfaces it.
- A new, author-opt-in step key, `structured_output: 'strict'` (`execution: agent` steps only): realm turns on
  Anthropic grammar-constrained ("strict") decoding for the step's submit tool, gated by a realm-owned
  eligibility check (some legal schemas are silently weakened or rejected by the API), a never-strand fallback
  ladder on live 400/503s, and full per-attempt disclosure in evidence (`diagnostics.structured_output`). See
  [`structured_output`](docs/reference/yaml-schema.md#structured_output-anthropic-strict-decoding). `realm
validate` also gains a per-step adoption nudge on its own informational channel.
- Authorable gate timeout (#291): five new `gate:` sub-keys — `timeout_seconds`/`on_expiry`/`default_choice`
  (the enforce clock) and `reminder_seconds`/`reminder_max` (the notify clock), mint-frozen into the run
  record. An expired, undisposed gate is enacted level-triggered by any of `submit_human_response`,
  `execute_step`, `realm run drain --expired` (new opt-in flag — bare `drain` stays byte-stable), the
  attending CLI process's own timer, or `realm listen --sweep-expired-gates <seconds>` (new opt-in flag) —
  every enactment point shares one idempotent arm matrix, so races between them NOOP harmlessly. A late human
  response to an already-expired gate gets an honest, disposition-specific refusal rather than being silently
  recorded as if it arrived in time. A new run-health finding, `gate_expired_awaiting_drive`, and EXPIRED/
  reminder-due-or-overdue rendering on `realm run list`/`inspect`/`get_run_state` disclose the window between
  expiry and the next drive. `realm run reclaim` never enacts a sibling gate's expiry itself — it only
  advises. See
  [`gate.timeout_seconds`](docs/reference/yaml-schema.md#gate-timeout-authorable-enforce-notify-clocks).

### Changed

- `examples/*/workflow.yaml`, the docs example schemas, and the `realm init` scaffold now declare
  `additionalProperties: false` on every object schema (congruence with the `structured_output` gate above) —
  this narrows Ajv validation at those steps (extra, previously-tolerated properties are now rejected). No
  constraint keyword (`minimum`/`maximum`/`minLength`/`maxLength`/`pattern`/etc.) was removed anywhere.
- `resolveMaxTokens` (the Anthropic provider's per-model output-token cap) no longer gives the claude-3.5
  family's own hard cap (8192) to every 4.x model too — 4.x/*-5/unknown future model ids now get 16384 (#309).

### Fixed

- `realm run list --status aborted` is no longer rejected — `aborted` was a valid `run_phase` value the
  `--status` filter's own validator had never been updated to accept (#289).

### Security

- Bumped `@modelcontextprotocol/sdk` 1.29.0 → 1.30.0 (exact-pin manifest bump, realm-mcp + realm-cli): adopts the
  upstream fix for GHSA-frvp-7c67-39w9 — the SDK's widened range now resolves `@hono/node-server` 2.1.0 (≥2.0.5,
  the patched line). **Retires the standing `not_affected` posture**: the audit-ci allowlist entry (both tiers) is
  removed and the OpenVEX document gains a `fixed` statement (v2) — the wait-for-upstream disposition set at
  v0.31.0 completes.
- Bumped `hono` 4.12.31 → 4.13.0 (lockfile-only, in-range): GHSA CORS-middleware ReDoS (moderate; realm's serve
  path uses hono core only — fixed in-range regardless).

- Bumped `fast-uri` 3.1.4 → 3.1.5 (lockfile-only, in-range via `ajv`): GHSA-7p8r-x3mc-p8w7 (HIGH, host confusion
  via backslash authority). Exposure LOW (same class as the v0.31.0 fast-uri triage: `ajv` uses fast-uri only for
  opaque `$ref` parsing and makes no trust decision on the parsed host) — fixed in-range regardless.
- Bumped `ip-address` 10.2.0 → 10.4.0 (lockfile-only, in-range via `@modelcontextprotocol/sdk`'s
  `express-rate-limit`): GHSA-mwp4-54f8-5fhr, GHSA-4xrf-jv44-h6hh, GHSA-22jq-vg5j-6vgg (HIGH, IPv4/IPv6
  parsing misclassification). Exposure LOW (used for client-IP classification in the MCP `serve` rate limiter;
  realm makes no SSRF-relevant address-trust decision) — fixed in-range regardless.
- Bumped `js-yaml` 4.3.0 → 4.3.1 (lockfile-only, in-range): GHSA-5p4m-2wfm-xmqj (HIGH, CVE-2026-59870 — quadratic
  CPU consumption in `!!omap` resolution; the 5.x fix line's backport to 4.x). Exposure LOW (same class as the
  v0.30.0 js-yaml triage: every `js-yaml` entry point in realm — the workflow loader, the extensions manifest
  loader, `realm validate`, test fixtures — parses operator/developer-authored local files, never untrusted
  network input) — fixed in-range regardless.

---

## [0.33.0] — 2026-07-27

### Fixed

- Fan-out zombie-gate resume: `realm resume` now clears a stale `pending_gate` loudly (a disclosure line) instead
  of silently carrying it forward.
- Grandfathered terminal-with-stale-gate runs (the `#282` class — genuinely terminal, but a leftover persisted
  `run_phase` still reads `gate_waiting`) were unpurgeable and unresumable.
- `rerun_if_failed` could mint a duplicate run for a completed workflow carrying a stale phase.
- `append_trace` accepted writes on terminal runs carrying a stale gate phase.
- Terminal exports falsely redacted claim nonces and suppressed the pending-finalizer warning.
- Run-phase derivation now ranks terminal markers (`terminal_state`, `aborted_at`, `abandoned_at`) above an open
  gate — stale `gate_waiting` labels heal on the next write.
- Fan-out gate-open, gate-resolution, and guard seals can no longer lose an overlap with a concurrent settle —
  deterministic CAS-loss (a stuck claim, a human decision reported "not recorded", a discarded guard
  terminalization) is now dead for stores that declare atomic settlement.
- Gate and guard terminal seals no longer fire their finalizers before the terminal commit — delivery is now
  ledger-mediated, exactly-once, and recoverable via `realm run drain` if a crash lands between commit and delivery.

### Changed

- Gate-open, gate-resolution, guard, and capability-block/compensating-release write paths migrate to atomic
  settlement (`RunStore.settleStep`); a non-declaring external store keeps the legacy write path plus an
  upgrade advisory, matching the increment-1 lockstep-upgrade posture.
- Refusal envelopes at the gate, guard, and capability-block surfaces are now uniformly typed, including a
  cancelled-gate disclosure ("your choice was NOT recorded") when a sibling abort cancelled the gate first.

### Added

- Dormant settlement delta kinds for gates/guards/release (`open_gate`, `settle_gate`, `settle_guard`,
  `release_step`) — engine-inert until the next increment — plus the settlement TCK laws covering them.
- `submit_human_response` gains an optional `responded_by` attribution pass-through (recorded, not enforced).
- Three new run-health finding classes for stale/corrupt gate states: a terminal record still carrying a
  pending gate, a settled gate entry coexisting with a live gate of the same id, and a resolved gate with a
  guard now awaiting its next drive.

## [0.32.0] — 2026-07-26

### Added

- `realm run list --stuck` now attributes cause — appends the failed-attempt count and latest validation summary
  for runs with a FailedAttemptStore sidecar (MCP-path runs; CLI-driven runs are unaffected).
- `get_run_state` and `realm inspect` now report a run's default-settled steps regardless of how the run sealed
  (complete, failed, or aborted), derived from evidence — closing the failure-path disclosure gap from #220.
- `RunStore.settleStep` (optional): atomic intent-based step settlement applied to fresh state under the store's
  own serialization, with the `applySettlement` pure transform, per-claim fencing tokens, the finalizer ledger, and
  a forcing conformance TCK.
- `realm run drain <id> [--force]` / `--all [--force]` / `--void <finalizer>`: recovers finalizers left undelivered
  by a crash between a settle's commit and its post-commit drain — dry-run by default (draining executes extension
  code), rank-pass rendering (actionable / lease-held / rank-blocked-behind-held-lease / no-pendings), and an
  operator void with lease-discriminated disclosure and full evidence provenance.
- `realm run purge` refuses (`STATE_RUN_BUSY`, reason `drain_pending`) to delete a terminal run with an undrained
  finalizer, in every mode including single-id `--force` — the escape is `realm run drain` / `--void`, never
  force-bypassing purge.
- `get_run_state` / `realm run list --stuck` / `realm inspect` gain a new run-health finding,
  `terminal_pending_finalizer`, for a terminal run carrying an undelivered finalizer — pointing at `realm run drain`.
- `start_run` (idempotent reuse) and `realm run export` now disclose undelivered finalizers on a terminal run
  ("N finalizer(s) not yet delivered — realm run drain `<id>`"); `realm agent --run-id` on a terminal run with
  pendings appends the same pointer to its refusal message.
- `get_workflow_protocol` gains one appended rule: a concurrent settlement of the same step by a sibling attempt
  resolves automatically — on `STATE_STEP_ALREADY_SETTLED`, call `get_run_state` and continue.
- Two new `WorkflowError` codes: `STATE_STEP_ALREADY_SETTLED` and `STATE_CLAIM_LOST` (the migrated seal sites'
  typed settle_step refusal envelopes).

### Fixed

- Run-file store locks now use jittered, bounded backoff (defeats thundering-herd lock contention under fan-out),
  and an exhausted lock acquisition is now a retryable `STATE_RUN_BUSY` instead of a fatal error.
- The fan-out seal wedge (issue #279): two sibling steps settling concurrently on the migrated paths now both
  record cleanly — no `STATE_SNAPSHOT_MISMATCH`, no lost outcome. Finalizers now fire strictly AFTER their
  triggering settle commits durably (post-commit drain), closing the latent fire-before-commit window the legacy
  read-then-update seal carried (a settle that lost a race could still have already fired its finalizers).
- `realm resume` now strips a stale `abandoned_at` marker in the same write that clears `terminal_state` (issue
  #281) — previously a resumed-and-re-terminalized run could still read as "abandoned" to a reader that treats
  `abandoned_at`'s presence as authoritative.

### Changed

- The engine's three seal sites (complete, fail, handler-abort) now settle via `RunStore.settleStep` when the
  store declares it — the legacy read-then-update path remains the fallback for a store that does not (fail-closed
  dormancy; this dual branch persists until a major version). **Upgrade all binaries sharing a `runsDir` together**
  — pending-finalizer guards (the purge refusal, the drain verb, the run-health finding) exist only from this
  version onward; an older binary sharing the same `runsDir` neither recognizes nor respects them.
- `realm resume` gained four refusals before its write: an aborted run is never resumable; a finalizer named via
  `--from` is refused (drain/void it instead); an unexpired drain lease refuses (bounded wait, never
  force-bypassable); and an in-progress claim now blocks resume unless it is provably stale (`--force` overrides
  only the unknown-age case, never a healthy claim).

---

## [0.31.2] — 2026-07-25

### Changed

- Bumped `uuid` from 13 to 14 (a `@sensigo/realm` core production dependency). The `v4` ID-generation API is
  unchanged, and uuid 14's raised Node floor (20) sits below realm's own `>=22` requirement — behaviour-neutral;
  consumers receive only a resolved-version update.
- Bumped `commander` from 14 to 15 (a `@sensigo/realm-cli` production dependency). realm-cli imports it as ESM, so
  commander 15's ESM migration is transparent and its `require(esm)` Node-22.12 note (which applies only to
  CommonJS `require('commander')`) does not affect realm — the `Command`/subcommand API is unchanged and the full
  CLI test suite passes. Behaviour-neutral.

---

## [0.31.1] — 2026-07-24

### Changed

- Bumped the `ajv` schema validator (a `@sensigo/realm` core production dependency) from 8.18 to 8.20.
  Routine dependency maintenance — realm's own usage is unaffected (it never enables ajv's `$data` option
  and requires Node ≥22), so there is no behaviour or API change; consumers receive only a
  resolved-version update.

---

## [0.31.0] — 2026-07-23

### Changed

- **In-conversation full-AJV correction for tool-using agent steps — the "reask layer" (issue
  #224).** A tool-using `execution: 'agent'` step whose model output has the right keys but the
  wrong types/enums/nested shapes could not be repaired before this change: the provider's
  in-conversation correction check (both `AnthropicProvider` and `OpenAIProvider`) validated only
  that required keys were present, so a type/enum/shape violation passed straight through to the
  engine's own AJV gate and died at the drive — where issue #217 deliberately declines to repair a
  tools-path step (a stateless re-call would re-execute every already-completed tool call). The
  correction loop now runs the SAME full AJV validation the engine itself uses
  (`validateAgentSubmission`, new in `@sensigo/realm`, alongside newly-exported
  `validateOutputSchema`/`RawValidationError`/`AgentSubmissionValidation`) — inside the RETAINED
  conversation, where tool results already survive and nothing re-executes. `validateAgentSubmission`
  is a provider-side REPLICA of the engine's own two throwing validators (never a unification —
  issue #220's rejection counting/exhaustion telemetry stays built on the engine's own separate
  Step 2b/2c checks, byte-unchanged), validates a declared `input_schema` and `output_schema`
  SEQUENTIALLY (never combined into one `allOf`, which would over-reject under
  `additionalProperties:false`), and mirrors the engine's `_debug`-field strip before validating
  either schema. `callStepWithTools`'s options gain two new additive-optional fields,
  `validationInputSchema`/`validationOutputSchema` (the step's raw declared schemas, consumed only
  by this correction loop) — the pre-existing `options.inputSchema` field is unchanged and keeps
  feeding the submit tool and system prompt exactly as before. The correction message itself is
  leak-safe: field paths/keywords/expected-types and schema-declared `enum`/`const` allowed values,
  **never the submitted/offending value**. Corrections draw on the same shared `maxToolCalls`
  budget as tool calls (a deliberate choice, not a gap) — a per-correction stderr breadcrumb
  (`⚠ output rejected (in-conversation); correcting (n)`) plus a new `correctionCount` on the
  cli-local `StepWithToolsResult` make that budget consumption visible instead of silent.
  Separately, **`OpenAIProvider.performFinalExtraction` no longer throws when the tool-call budget
  is exhausted and the last output is still schema-invalid — it now returns that output, exactly
  like `AnthropicProvider` already did.** This unifies both providers on the posture issue #220
  depends on: a returned (even invalid) output flows through the engine's own Step 2c
  `countRejection`, so the rejection is counted and exhaustion terminalizes normally; a thrown
  error is instead caught by `run-agent.ts`'s outer catch, which returns `'failed'` without ever
  reaching the engine — the run is never counted, never sealed, and a re-attach re-executes every
  tool call from scratch. Only a genuine PARSE failure (no usable JSON object at all) still
  throws. No behavior change for `callStep`-only (non-tool) agent steps, and no change to the
  engine's own validation gate, `execute_step` telemetry, or the #217 repair-gate's tools-path
  refusal.

### Security

- **`fast-uri` bumped 3.1.2 → 3.1.4 — fixes two HIGH host-confusion advisories**
  ([GHSA-4c8g-83qw-93j6](https://github.com/advisories/GHSA-4c8g-83qw-93j6) failed-IDN-canonicalization
  and [GHSA-v2hh-gcrm-f6hx](https://github.com/advisories/GHSA-v2hh-gcrm-f6hx) literal-backslash
  authority delimiter, both CVSS 7.5), a transitive dependency of `ajv`. Within the existing `^3.0.1`
  range (lockfile-only; no `package.json` change, no `overrides`). Realm exposure is LOW: `ajv` uses
  `fast-uri` only to parse author-controlled schema `$id`/`$ref` references, never for a host-based
  security decision, so the host-confusion path is not weaponizable in realm. Clears the
  pre-publication `npm audit` gate.
- **`hono` bumped 4.12.25 → 4.12.31 (via Dependabot #241) — clears three MODERATE advisories**
  ([GHSA-xgm2-5f3f-mvvc](https://github.com/advisories/GHSA-xgm2-5f3f-mvvc) API-Gateway-v1 header
  de-duplication, [GHSA-hvrm-45r6-mjfj](https://github.com/advisories/GHSA-hvrm-45r6-mjfj) `hono/jsx`
  per-request context isolation, [GHSA-w62v-xxxg-mg59](https://github.com/advisories/GHSA-w62v-xxxg-mg59)
  `hono/css` `cx()` JSX escaping bypass), a transitive dependency of `@modelcontextprotocol/sdk`.
  Within the SDK's existing `^4.11.4` range (lockfile-only; no `package.json` change, no `overrides`).
  **Realm exposure is NONE:** all three advisories live in optional hono entrypoints (`hono/aws-lambda`,
  `hono/jsx`, `hono/css`); realm's only HTTP surface is the SDK's `StreamableHTTPServerTransport`
  (JSON-RPC over HTTP), which exercises hono _core_ routing only — it renders no JSX, uses no `cx()`,
  and runs no API-Gateway adapter.

---

## [0.30.0] — 2026-07-21

### Added

- **Bounded validation-rejection exhaustion, PR-1 (issue #220).** A persistently schema-rejected
  `execution: 'agent'` step is no longer an unbounded wedge: `RunRecord.validation_rejections?:
Record<string, number>` (additive, joins the #188 `LoadBearingRunRecordField` closed set) counts
  the two model-attributable rejection codes (`VALIDATION_INPUT_SCHEMA`/`VALIDATION_OUTPUT_SCHEMA`)
  per step, pooled across writers, never reset. `countRejection` (the engine's single counting
  chokepoint) persists the count via a bump-and-report CAS write — the rejection's own envelope
  keeps reporting the pre-write version, so the #217 in-drive repair gate's `run_version`
  comparison stays sound across repeated repairs. At `count ≥ threshold`
  (`DEFAULT_VALIDATION_EXHAUSTION_THRESHOLD = 6`, exported; per-step override via
  `validation_exhaustion: { threshold }`, integer ≥ 1) the engine mints a NEW `VALIDATION_EXHAUSTED`
  error and falls through to a REAL step failure — claims, fails, drains `on_outcome: fail`
  finalizers when the run completes, seals, exactly like any other dispatch failure. On a later
  SUCCESS settle with an accrued count > 0, the settle evidence is stamped
  `diagnostics.validation_rejections: N` ("succeeded after N rejections"). `VALIDATION_EXHAUSTED`
  joins the MCP `execute_step` telemetry set (its `ajv_errors` sourced from
  `error_details.last_ajv_errors`). `realm agent` warns once per step, at drive time, when
  `--schema-retries`'s own repair budget exceeds the step's effective exhaustion threshold
  (operator intent would otherwise be silently truncated mid-loop). Advisory-only elsewhere (#119):
  a store not declaring `validation_rejections` draws a softened durability caveat on every counted
  rejection; `create_workflow` draws a targeted "register-time only" warning for a submitted
  `validation_exhaustion` key (dynamic workflows are still auto-enrolled at the default posture).
  `$settlement` is reserved as a step name NOW (both the YAML loader and `create_workflow`) ahead
  of a later PR's namespace mint — the PR-ordering interlock that prevents an inter-PR gap from
  registering a step name that would become load-refused the instant the mint ships. PR-2
  (fail-open `mode`/`default_output`) and PR-3 (the `$settlement` mint) are separate, later
  changes — this PR is counting + terminalization only.

- **Declared fail-open for bounded validation-rejection exhaustion, PR-2 (issue #220).**
  `validation_exhaustion` gains `mode?: 'fail' | 'default'` and `default_output?: unknown` —
  **strictly opt-in; every existing workflow keeps PR-1's `mode: 'fail'` behavior byte-for-byte,
  with zero change to counting, terminalization, or #217's repair gate.** An author opting a step
  into `mode: 'default'` must also declare `output_schema` and a `default_output` that validates
  against it — enforced at LOAD TIME by reusing the exact runtime AJV validator
  (`validateOutputSchema`), so a fallback that would itself fail runtime validation is refused
  before the workflow ever registers. On exhaustion, the engine SETTLES the step successfully with
  `default_output` instead of failing the run: the settle evidence is stamped
  `diagnostics.settled_by_default: true` alongside `diagnostics.validation_rejections: N`; the
  success `ResponseEnvelope` carries a matching top-level `settled_by_default: true` and a
  human-readable disclosure line in `warnings` (both survive the MCP tool wrapper's strip). A
  `human_confirmed`/`human_reviewed` step opens its gate on the `default_output` preview instead
  (fail-safe — the human sees the substitution before it settles; a `reject` choice still settles
  the step with that output — a rejecting human does not "un-default"). `RunRecord` gains an
  additive-optional `defaulted_steps?: string[]` — a run-level convenience list of every step that
  settled via its declared default in this run, stamped onto the sealed record ONLY on the
  `'complete'` terminal transition (a run that later fails after a mid-workflow default-settle
  does not carry this field on its `'fail'`-sealed record; the per-step evidence stamp is the
  durable per-step truth regardless). `defaulted_steps` joins the #188
  `LoadBearingRunRecordField` closed set under a new membership class (a write-site
  disclosure-integrity advisory, alongside the existing read-site-consumer class) — a store that
  doesn't declare it durable draws an explicit warning rather than silently losing the marker.

- **The `$settlement` evaluation-root namespace, PR-3 (issue #220) — the final piece.** Exposes
  PR-2's fallback-provenance disclosure to every workflow evaluation surface: for each step that
  has SETTLED (`completed_steps ∪ failed_steps`), `$settlement.<step>.settled_by_default` and
  `$settlement.<step>.validation_rejections` let an author branch on whether a dependency
  default-settled — `when: ["$settlement.<dep>.settled_by_default == false"]`,
  `abort_unless: [...]` on a guard, a `precondition`, or (via the nested
  `context.resources.$settlement.<dep>.…` spelling) `input_map`/gate messages/template filters.
  Minted by a new pure exported helper, `buildSettlementNamespace(run)`
  (`packages/core/src/engine/eligibility.ts`), called from the ONE core chokepoint
  (`buildEvidenceByStep`) so every engine surface inherits it for free, and separately from
  `realm replay` (which builds its own evidence map) so a replayed precondition can never diverge
  from the live verdict. A `$settlement.<dep>` reference where `<dep>` is not a direct dependency
  of the referencing step is **load-refused** on `when`/`abort_unless`/`preconditions` (the same
  one-hop rule `when` already enforces for ordinary step references) — see the new `$settlement`
  section in `docs/reference/yaml-schema.md` for the full per-root spelling table and the named
  residual (a bad FIELD name, as opposed to a bad dependency name, is not load-refused anywhere;
  `input_map`/templates resolve it to `undefined` silently, matching their existing behavior for
  any other unresolvable reference).

### Changed

- **AUTO-ENROLLMENT (issue #220): every `execution: 'agent'` step with a countable schema now
  terminalizes after 6 persistent rejections by default — there is no reachable per-step opt-out
  in PR-1.** This is deliberate: an unbounded, silently-write-free rejection wedge is strictly
  worse than an honest, finalizer-visible failure (the #138/#140 precedent). Override the default
  via `validation_exhaustion: { threshold: N }` (`N ≥ 1`; `1` disables in-drive schema-repair,
  since the very first rejection already meets it).
- **`create_workflow`'s step-id reservation gains a pre-existing gap fix (issue #220): `run` and
  `context` are now refused as step ids, mirroring the YAML loader's own long-standing reservation
  (`create_workflow` never enforced either before this change).** `$settlement` joins both
  reservations as a new refusal on a name that was previously loader-legal (see the PR-ordering
  interlock note above).
- **Two new loader `WarningCode`s for `validation_exhaustion`, PR-2 (issue #220):
  `UNKNOWN_VALIDATION_EXHAUSTION_KEY` replaces PR-1's reuse of `UNKNOWN_STEP_KEY` for an
  unrecognized sub-key (closes an incoherence against the structurally identical retry-key
  family, which stays `warn`); `DEAD_VALIDATION_EXHAUSTION_CONFIG` warns when `default_output` is
  declared without `mode: 'default'` (inert, not an error).** Both default to `warn` — no existing
  workflow's load behavior changes.
- **`ResponseEnvelope` gains two additive-optional top-level fields (issue #220 PR-2):
  `settled_by_default?: boolean` (set only on the success envelope of a step that just settled via
  its declared default, never on a gate-open or human-response envelope) and `defaulted_steps?:
string[]` (mirrors `RunRecord.defaulted_steps` on a terminal `complete` envelope).** Both are
  absent on every envelope for a workflow that doesn't use `mode: 'default'` — no observable change
  for existing consumers.
- **`buildEvidenceByStep` (a PUBLIC core export, issue #220 PR-3) now always includes a
  `$settlement` key in its returned map — any external consumer iterating its keys as step ids
  will now also see `$settlement`.** No workflow BEHAVIOUR changes: a workflow that never
  references `$settlement` evaluates identically to before (the added key is inert unless
  referenced) — but the public-export OUTPUT SHAPE does gain the key on every call, hence the
  `Changed` grade rather than a claim of byte-identical output.

### Security

- **`js-yaml` bumped 4.2.0 → 4.3.0 — fixes a HIGH-severity denial-of-service in the workflow YAML
  parser ([GHSA-52cp-r559-cp3m](https://github.com/advisories/GHSA-52cp-r559-cp3m) / CVE-2026-59869,
  CVSS 7.5).** A crafted chain of YAML merge keys (`<<: *anchor`, each mapping merging the previous)
  could force quadratic CPU on linearly-sized input. 4.3.0 backports the `maxTotalMergeKeys` guard
  (default 10000) — a pure resource bound, not a parsing-semantics change: every legitimate workflow
  parses identically (realm authors no merge keys anywhere), while a pathological chain now throws a
  catchable error surfaced as `RESOURCE_FORMAT_INVALID`. Within the existing `^4.2.0` range
  (lockfile-only; no `package.json` change). realm's real-world exposure was LOW — every byte reaching
  the parser is operator-trusted (workflow files, the deployment manifest); no agent/network/registry
  path routes through `js-yaml` (the MCP surface is zod/JSON end-to-end) — but the fix is free,
  behaviour-neutral, and clears the release audit gate (production `npm audit` now reports 0 high).

---

## [0.29.0] — 2026-07-20

### Added

- **`RETRY_INERT_NON_AUTO` loader advisory for bare `retry:` sub-keys on a non-auto step (issue
  #218).** Extends #140's W5 (`TOTAL_TIMEOUT_NON_AUTO`, cap-only) family: a `retry:` block with no
  `total_timeout_seconds` on an `agent`/`guard` step now also draws a warning — the built-in
  dispatch path never throws for these steps, so `max_attempts`/`backoff`/`base_delay_ms` are
  otherwise silent dead config. Mutually exclusive with W5 by construction (exactly one of the two
  fires for any non-auto retry block that loads). Advisory only (#119) — `create_workflow` stays
  lenient; `validate --strict`/`register --strict` fail on it via the existing #169 accumulators.

- **In-drive schema-feedback repair loop for `realm agent` (issue #217).** When an `execution:
'agent'` step's output is rejected by `output_schema`/`input_schema` validation
  (`VALIDATION_OUTPUT_SCHEMA`/`VALIDATION_INPUT_SCHEMA`), the drive now re-prompts the SAME step
  with the validator's errors appended — a PRISTINE copy of the original prompt plus the LATEST
  rejection's whitelisted summary only (never accumulated, never the raw Ajv error array, which
  can carry schema-declared values like `enum.allowedValues`). New `--schema-retries <n>` flag on
  `realm agent` (default `2`, non-negative integer, `0` disables and reproduces today's
  single-attempt behavior byte-for-byte); one stderr line is printed per repair attempt, and the
  eventual failure message gains an "after N schema-repair attempts" suffix once at least one
  repair ran. Applies to both the plain `callStep` path and the MCP tools path (tools-path repair
  is scoped to a ZERO-toolCall attempt only — a repair after a tool actually ran is out of scope
  for this pass; see the `ToolCapableLlmProvider.callStepWithTools` JSDoc for the provider
  contract this relies on). Auto steps and the MCP protocol path are entirely unaffected — zero
  engine change. New core export-adjacent addition: `summarizeAjvErrors` (in
  `buildFailedAttemptRecord`'s `validation_error_summary`) now carries two additional
  keyword-conditional, key-name-only fields, `additional_property`/`missing_property`, feeding the
  repair prompt's summary without ever leaking a submitted or schema-declared value. Semver:
  minor-additive.

- **Typed run-health classification with honest per-surface reporting (issue #221).** New
  `classifyRunHealth` (core, `packages/core/src/engine/run-health.ts`) is the SINGLE shared
  predicate the three READ surfaces — `get_run_state`, `realm run list --stuck`, and `realm run
inspect` — now all derive from, so none of them can silently drift from another about what
  "wedged" or "idle" means. (`realm run reclaim` reads the SAME underlying record facts — settle
  sets, `capability_blocks`, reclaim-audit evidence — via its own independent discriminator; see
  the Changed entry below.) Pure, read-only, definition-optional, `now`-injectable. Classifies a run into zero
  or more typed `RunHealthFinding`s (`never_claimed_idle` | `stale_claim` | `wedged_gate_sibling` |
  `capability_block`); a new `never_claimed_idle` kind closes the gap the issue reported — an
  advanced-but-parked run (no claimed step, idle past a threshold) is now surfaced everywhere, not
  just by `list --stuck`. Default age threshold: `DEFAULT_IDLE_THRESHOLD_MS` (24h, exported,
  engine-minted — detection never requires an operator-supplied threshold). `get_run_state` gains
  an additive `run_health?: RunHealthFinding[]` field (present only when non-empty) plus a single
  advisory `warnings[]` line when findings exist; the pre-existing `stuck_claims`/
  `capability_blocks` arrays are kept for backward compatibility, with `run_health` documented as
  their canonical superset. `get_run_state` also gains a claims-field store-fidelity caveat
  (mirrors the existing issue #188 `capability_blocks` caveat) — when the configured run store
  does not declare `persistsClaims: true`, a warning names claim-liveness state as unavailable
  rather than silently reading as healthy. `next_actions_status` is completely unaffected by this
  change (fine-maps-to-coarse, never the reverse). `realm run inspect` renders findings after the
  `Updated:` line. Semver: minor-additive.

### Changed

- **`realm run reclaim`'s outcome for a step with no active claim (issue #221).** New
  `ReclaimOutcome` member `'no_active_claim'` replaces the previous conflation of "never claimed"
  with `already_settled` for any step not currently in `in_progress_steps` and not in
  completed/failed/skipped — that conflation was misleading (a previously-reclaimed or
  capability-blocked step WAS touched, so calling it "settled" reads like a resolution when it is
  an idempotent no-op). `already_settled` is now reserved for the genuinely-settled case
  (completed/failed/skipped). An optional, evidence-earned `detail` field
  (`'previously_reclaimed'` | `'capability_blocked'`) further narrows `no_active_claim` when
  positive evidence supports it — never inferred from absence. The single-step CLI message for
  this outcome is now honest: "no active claim on 'X' and it is not settled — nothing to reclaim.
  If its dependencies are satisfied, driving the run will execute it." (never "still eligible" —
  unverifiable without the definition, which single-step reclaim does not load). Batch mode
  (`--all`) now prints the neutral `•` glyph (rather than `✓`) for every non-mutating outcome,
  reserving `✓` for the one outcome that actually mutated the run (`reclaimed`).
- **`realm run list --stuck`'s never-claimed detection is now age-gated (issue #221, disclosed
  behavior change).** Previously, `--stuck` flagged EVERY `running` run with no currently-claimed
  step — including a healthy run simply between agent drives (agent claims are call-scoped, so
  this branch matched a normal at-rest state, not just a genuine wedge). `--stuck` now adopts
  `classifyRunHealth`'s `never_claimed_idle` kind, which requires the run to have been idle for at
  least `DEFAULT_IDLE_THRESHOLD_MS` (24h) before flagging it — the reference surface was itself
  over-broad; the fix is a typed, discriminating classification rather than every surface
  converging on the old boolean. A new `--older-than <duration>` option overrides the threshold
  (reuses the shared `parseDuration` CLI leaf, e.g. `--older-than 6h`); `--older-than 0m` restores
  today's unconditional breadth (bare `0` is rejected — use `0m`). `--older-than` requires
  `--stuck`. The claim-based (`stale_claim`/`wedged_gate_sibling`) and capability-based
  (`capability_block`) detections are UNCHANGED and age-independent — only the never-claimed branch
  is newly age-gated. `list --stuck` now prints the active threshold (e.g. `(threshold 24h)`).
  This issue's own future narrowing (cause-attribution/sidecar enrichment) supersedes #219's AC-1
  ("bare `--stuck` behaves as today") with this rationale.

---

## [0.28.0] — 2026-07-19

### Added

- **Declaration-gated in-place timeout-retry with a clipping total-time cap (issue #140).**
  `retry.on_timeout: true` opts a step into retrying its own `STEP_TIMEOUT` in place, consuming a
  normal retry attempt — legal ONLY when the step also declares `idempotent: true` (a hard error
  at load otherwise, `on_timeout` requires `idempotent`; the engine independently re-checks the
  same conjunct at dispatch time as a programmatic-gate advisory for hand-built definitions that
  bypass the loader). This is a STRONGER attestation than `idempotent`'s existing sequential-reapply
  guarantee: a timeout-retry can run concurrently with the still-in-flight original attempt (the
  aborted transport request may still be executing remotely), so `on_timeout` declares that any
  number of concurrent executions — including a partial prior application (a committed prefix) —
  are harmless. `retry.total_timeout_seconds` (standalone-legal, does not require `on_timeout`)
  bounds the total wall-clock across every attempt (Temporal-`ScheduleToClose`-style); when the cap
  is reached mid-schedule, the step settles as `STEP_RETRY_EXHAUSTED` with a structured
  `exhausted_by: 'total_timeout'` (vs. `'attempts'`) discriminator, both in the dispatch-failure
  envelope's `error_details` and on the final attempt's evidence snapshot (durable even on the
  issue #134 recoverable-incapability settle path, which never wraps the error). Per-attempt
  evidence gains `effective_timeout_seconds` (now per-attempt, not step-wide) and `clipped_to_ms`
  (present on any attempt whose bound was reduced by the cap). New exported helpers
  `resolveCapMs`/`worstCaseScheduleSeconds` (core); the latter is now the single formula shared by
  the engine's cap and the claim-liveness horizon (`computeClaimDeadline`), so the two can never
  independently drift apart. New loader diagnostics: `UNKNOWN_RETRY_KEY` (unrecognized `retry:`
  key), `ON_TIMEOUT_SINGLE_ATTEMPT` (`on_timeout` with an effective `max_attempts` of 1),
  `TOTAL_TIMEOUT_BELOW_ATTEMPT` (a declared cap that can never cover even a single attempt),
  `TOTAL_TIMEOUT_NON_AUTO` (the cap is inert off `execution: 'auto'` dispatch). Semver: minor-additive.

### Changed

- **AMENDED default (issue #140):** a retry-configured `execution: 'auto'` step with no explicit
  `retry.total_timeout_seconds` is now DEFAULT-CAPPED at the shared worst-case-schedule formula
  (`max_attempts × the step's own per-attempt timeout + the declared backoffs between attempts`) —
  the same formula the claim-reclaim horizon already used. The default cap equals the step's own
  declared schedule, so the horizon number is unchanged **for the default-cap population**, and
  the cap binds only when a runtime wait (a rate-limit `retry_after`) pushes an attempt's actual
  wall-clock MATERIALLY past that declared schedule. A step declaring an EXPLICIT
  `retry.total_timeout_seconds` instead widens the horizon to `cap + margin` (record §3) — so a
  legitimate long-wait opt-in is never mislabeled `claim_stale` mid-sleep. **This is a deliberate,
  disclosed behavior change:** a retry-configured step whose runtime waits exceed its own declared
  schedule now settles as an honest `STEP_RETRY_EXHAUSTED (exhausted_by: 'total_timeout')` instead
  of sleeping past its claim horizon — closing the silent-duplicate hazard where a
  `claim_stale`-labeled, still-legitimately-sleeping step could become eligible for a premature
  `realm run reclaim --all --force` re-drive.
- The `idempotent` step hint now documents (and the loader's `IDEMPOTENT_INERT_IN_FINALIZER`
  warning now states, variant-aware on whether `retry.on_timeout` is also declared) that it gates
  TWO separate opt-in mechanisms — the pre-existing bounded-time auto-reclaim allow-list (inert in
  a finalizer-bearing workflow) and, since #140, `retry.on_timeout`'s concurrency-safety gate
  (live in every workflow, finalizer-bearing or not).
- The zombie-stacking caveat (an abandoned, abort-ignoring handler call left running behind a
  retried attempt) is sharpened: a synchronous handler can never stack one (it monopolizes the
  event loop); an asynchronous handler that ignores its abort signal can stack up to
  `max_attempts − 1` behind the currently-live attempt — now reachable from `on_timeout` alone,
  not only from a normal retryable error racing a slow-but-not-yet-timed-out prior attempt. The
  zombie count stays cap-bounded (the total-time cap bounds the ENGINE's own retry loop; it
  cannot reach into a remote server still processing an already-abandoned request).
- The agent protocol's `wait_and_proceed` prose (`generator.ts`) now notes `STEP_RETRY_EXHAUSTED`
  surfaces "on exhaustion of attempts or total-time budget" (was "on exhaustion").
- `RETRY_NO_TIMEOUT`'s advisory text now also names the compounding total-time-budget exposure
  (previously described only the per-attempt bound).

### Fixed

- Runtime `retry_after` sleeps are now bounded for every retry-configured `execution: 'auto'` step
  (default cap = the declared worst-case schedule; an explicit `retry.total_timeout_seconds`
  overrides it) — previously, an uncapped retry-configured step could sleep an arbitrarily long
  rate-limit `retry_after` well past its own claim-liveness horizon. The `claim-liveness.ts`
  `computeClaimDeadline` JSDoc's prior "does not attempt to model `retry_after`" caveat is retired
  accordingly — runtime enforcement now tracks the same declared-schedule assumption the detection
  horizon always used.

---

## [0.27.0] — 2026-07-18

### Added

- **`TraceBufferStore`'s fenced trio (issue #207, PR-1 of 2).** Three new OPTIONAL methods —
  `appendFenced`, `deleteFenced`, `deleteAllForRunFenced` — let a store fence a write or delete
  against a caller-supplied guard that re-verifies its premise inside the same critical section the
  destructive effect uses, closing the race where an unconditional `delete()` could destroy trace
  data a concurrent `append()` just committed. Declaring any one of the three requires declaring
  all three; declaring the trio also commits the store's legacy `read()`/`delete()`/
  `deleteAllForRun()` to serialize on the same per-(runId, stepId) critical sections. Both in-repo
  stores (`JsonTraceBufferStore`, `InMemoryTraceBufferStore`) now declare the trio — dormant until
  a consumer adopts it (this PR touches no call site; see #207 PR-2 for that). A new exported core
  helper, `isStepSettledOrInFlight`, centralizes four inlined four-array membership checks into one
  chokepoint (all four already covered `skipped_steps` correctly — no behavior change at these
  sites; the separate, latent `skipped_steps` omission in `append_trace`'s own eligibility check is
  closed in PR-2, when that tool adopts the helper). A new framework-agnostic
  conformance TCK (`@sensigo/realm-testing`'s `fencedTraceBufferContract`) forces any fenced-trio
  store to prove `STRUCTURAL`/`FENCE_REFUSES`/`CS_OCCUPANCY`/`PER_KEY_INDEPENDENCE`/
  `NO_SILENT_LOSS` — a store enforcing the fence via a transaction-scoped SQL predicate instead of
  an in-process critical section produces an explicit, visible documented-skip for the three
  latch-based laws rather than a silent omission (that store's own in-transaction suite must verify
  race closure — mirroring `CLAIM_SINGLE_OWNER`'s own cross-host caveat, issue #188). Semver:
  minor-additive.
- **Envelope advisory on unfenced trace stores (issue #207, PR-2 of 2).** `append_trace` warns
  (deduped per store-constructor-name, plus a `warnings` entry on every affected response) when
  the configured `traceBufferStore` does not declare the fenced trio — appended entries are not
  fenced against a concurrent settlement and may end up neither adopted nor refused. Auto-clears
  once the store declares the trio.
- **`append_trace` capacity early-warning (issue #208).** Responses now carry an advisory
  `warnings` entry once the step's trace buffer crosses 80% of either ceiling (entry count or
  bytes, whichever is closer to its own limit) — actionable before the buffer hits `BUFFER_FULL`
  outright. Purely advisory (never gates, never changes `status`) and store-agnostic (reads only
  `AppendResult`'s already-returned fields; works identically regardless of which
  `TraceBufferStore` implementation is injected).
- **`TraceBufferStore` capability ladder + sealed-WAL preservation + writer-nonce carriage (issue
  #197, PR-1 of 2 — store layer only, behaviorally INERT in production until PR-2 wires it into any
  call site).** Two new OPTIONAL, independently-declarable capability-ladder rungs a fenced-trio
  store may additionally implement — `traceCapabilities?: ReadonlySet<'seal' | 'writer_nonce_carriage'>`
  — with one authoritative predicate module (`storeDeclaresSeal`, `storeDeclaresNonceCarriage`,
  `validateTraceCapabilities`) as the only way any caller may check them: `writer_nonce_carriage`
  requires `seal` requires the fenced trio; the trio alone stays fully legal (undeclared is always
  the honest floor, never an error). `sealFenced(runId, stepId, guard)` atomically retires a live
  WAL to a new sealed artifact under the SAME per-key critical section the fenced trio uses — a
  no-clobber `link`-then-`unlink` move (never `rename`, which would silently overwrite), bytes moved
  verbatim, bounded by a new `SEALED_ARTIFACTS_LIMIT_PER_STEP` (falls back to the existing
  destructive drain on cap); `listSealedForRun(runId)` reads them back. `append`/`appendFenced` grow
  a trailing `options?: {writerNonce?: string}` — an opaque, client-minted writer identity carried
  through to `read()`'s already-existing `BufferedEntry._nonce` (never fabricated for a genuinely
  bare line). New per-WRITER budget enforcement (today's `BUFFER_LIMIT_COUNT`/`BUFFER_LIMIT_BYTES`,
  values unchanged, now documented as per-writer) alongside a new, additive whole-FILE backstop
  (`BUFFER_BACKSTOP_COUNT`/`BUFFER_BACKSTOP_BYTES`, 2×) — a `BUFFER_FULL` refusal's `details` now
  carries a structured `scope`/`binding_dimension`/count+bytes triples/file-scope occupancy
  evidence shape. **Compat law: for all-bare traffic every existing `AppendResult` field is
  numerically byte-identical to before this capability existed** (the file backstop is
  arithmetically unreachable with a single writer — emergent, not special-cased); new `file_*`
  fields are additive-only. Both in-repo stores (`JsonTraceBufferStore`, `InMemoryTraceBufferStore`)
  now declare both rungs. The fenced-trio conformance TCK (`@sensigo/realm-testing`) grows five new
  laws (`CARRIAGE_ROUND_TRIP`, `SEAL`, `SEAL_BUDGET`, `PER_WRITER_BUDGET`, `VERBATIM`), each
  producing an explicit, visible documented-skip for a store that doesn't declare the relevant
  rung — never a silent omission (mirroring the existing `fenceForm: 'native-predicate'` skip
  precedent). **Nothing in this PR mints or reads a nonce at any real call site, and no engine/
  MCP-tool/CLI behavior changes** — that adoption is PR-2.
- **Attributed adoption: the writer-nonce ladder wired everywhere (issue #197, PR-2 of 2 — the
  adoption this program exists for).** `append_trace` and `execute_step` gain an optional
  `writer_nonce` argument (opaque, client-minted, 1–128 chars, no leading/trailing whitespace —
  every shape violation routes through one typed `VALIDATION_EMPTY_VALUE` refusal, never a bare
  zod/SDK error). A new core module, `trace-adoption.ts`, exports the ONE authoritative predicate
  (`adoptsLine`/`partitionBufferedEntries`: `adopted(line) ⇔ line.nonce ≡ claimant.nonce, absent ≡
absent`) — used identically by the pre-claim `trace_schema` enforce-gate and the post-claim
  adoption split (ADOPTION_CONGRUENCE: a foreign-nonce-only WAL can never gate a nonced claimant).
  The claimant's nonce is honored ONLY when the configured `traceBufferStore` declares
  `writer_nonce_carriage` (the activation gate) — on a lesser store it is IGNORED entirely (the
  honest #185 adopt-all floor) plus a loud advisory naming the missing leg. Three-way honest split
  on `trace_summary`: `buffered_lines_adopted` (⊥-adopted, existing caveat, narrowed to bare-only —
  numerically unchanged for all-bare traffic), new `attributed_lines_adopted` (own-nonce adopted,
  NO caveat — "writer continuity verified, strength conditional on nonce secrecy", never "faithful"),
  new `foreign_lines_preserved` (a different writer's lines, preserved not adopted, with a pointer
  to `realm run export` — foreign nonce VALUES never appear in any warning/envelope). Mirrored as
  additive `adopted_own`/`adopted_anonymous`/`preserved_foreign` on the `execute_step`
  `ResponseEnvelope`, set by the engine (the MCP layer never sees per-line nonces); a half-minted
  advisory fires when a nonced claimant finds only bare lines, or a bare claimant finds every
  foreign line under one shared nonce (signature heuristics — no same-attempt rescue, ever).
  `append_trace` gains a downgrade-detector marker, `writer_nonce_applied: true`, present only when
  a nonce was both supplied and actually carried. At settle time (success and failure), a step
  whose post-claim read found foreign lines now SEALS the WAL (via PR-1's `sealFenced`) instead of
  destroying it, on any seal-declaring store — `preserved_foreign === 0` (the common case, and the
  only case on a non-seal store) keeps today's plain `delete()`, byte-identical; the run record
  carries detection counts only, never the seal outcome (that rides the envelope warning only).
  Reclaim now preserves too: on a seal-declaring store, both fenced call sites `sealFenced` the
  ENTIRE stale WAL (zero-cooperation, no partitioning) instead of draining it, with the existing
  version fence unchanged; a non-seal (trio-only) store keeps the #207 destructive drain, byte-frozen.
  `realm run`/`realm agent` gain `--mint-writer-nonce` (mints a fresh UUIDv4 per step-attempt; no
  caller-fixed value is ever accepted). `realm run export`'s bundle bumps to
  `realm_export_version: 3`, adding `sealed: Record<stepId, SealedArtifact[]> | null` (`null` =
  the store doesn't declare `seal`; `{}` = declares it but this run has none) via the new
  `listSealedForRun`; a non-terminal export redacts every `nonce` value belonging to a step
  currently in `in_progress_steps` with a fixed `"[redacted-live-claim]"` marker (claims never
  persist their own nonce, so this stateless step-liveness proxy is the only disclosure control
  available — terminal exports are always verbatim). `purge`/`gc` needed NO code changes — PR-1
  already routed sealed artifacts through `deleteAllForRun`/`listOrphans`; verified with new tests,
  not just trusted. A new dormant strict posture, `REALM_REQUIRE_WRITER_NONCE` (env, read per call,
  default off), refuses a bare agent-step call on `append_trace`/`execute_step` and force-enables
  CLI minting when set — zero behavior change while unset. `get_workflow_protocol` gains one
  affordance line teaching cooperating agents to mint a nonce (opt-in, mirroring `append_trace`'s
  own posture). **Zero-cooperation byte-identity holds for all-bare traffic through every changed
  path** (modulo additive fields appearing only when a nonce was provided) — the sole deliberate
  carve-out is reclaim, which now seals rather than drains an all-bare WAL on a seal-declaring
  store (preserve-ALL is the point, not a violation).

### Changed

- **The fenced trio is now adopted everywhere (issue #207, PR-2 of 2 — closes the race PR-1's
  interface made possible).** `append_trace`'s refusal taxonomy (`details.step_state` ∈
  `{completed, failed, skipped, in_progress, run_terminal, run_not_found}`) replaces the old
  lumped `already_claimed` value; the `in_progress` refusal's `agentAction` is now
  `resolve_precondition` (was `report_to_user` — the same state must never yield two different
  agent actions elsewhere, mirroring `claimStep`'s own `STATE_STEP_ALREADY_CLAIMED` precedent);
  a `skipped` step now correctly refuses too (the latent omission #207 identified — previously a
  skipped step could still accept a trace append). `execute_step`'s trace-store read failures now
  return a typed, retryable `ENGINE_STORE_FAILED` envelope instead of throwing uncaught: a
  pre-claim read failure consumes no claim; a post-claim read failure performs a compensating
  un-claim (built from the engine's own claim record, CAS'd against its version — a concurrent
  actor that already resolved the claim is never stomped). `reclaim`'s WAL clear now moves BEFORE
  the un-claiming update on a declaring store, version-fenced against the reclaim decision
  (skips and warns, buffer left intact, if the run changed since); it warns with the destroyed
  entry count when it proceeds (the #198 delta — previously silent). `purge` maps a busy/resumed
  run's WAL delete to its existing `blocked` bucket (extends #184's terminal-re-verify to the WAL
  artifact layer); `gc`'s orphan-artifact sweep re-verifies run absence at destruction time,
  routing a `save()`-re-import race to a new, exit-code-neutral `resurrected` bucket rather than
  reaping a file that is no longer actually orphaned.

### Fixed

- **CLI executors (`realm run`, `realm agent`) now adopt streamed WAL trace (issue #207, PR-2 of
  2).** Both constructed no `traceBufferStore` at all — an agent step's `append_trace` calls
  under a CLI-driven run were silently neither adopted nor refused. An `execute_step` success
  settlement's own WAL-cleanup failure (e.g. lock contention) no longer produces an error envelope
  on an already-durably-completed step — it degrades to a warning, as the equivalent failure
  cleanup on the failure-settle path already did.

---

## [0.26.0] — 2026-07-16

### Added

- **The `RunStore` contract now declares field fidelity (issue #188).** A store declares (via optional `persistedRunRecordFields`, fail-closed default) which load-bearing `RunRecord` fields it round-trips; the engine surfaces an honest diagnostic — instead of silently misreading a dropped field as legitimate absence — when a store doesn't persist a field it depends on (`capability_blocks` → capability-block state unavailable; `workflow_context_snapshots` → snapshot history not durable; `extension_identity` → drift detection unavailable). A framework-agnostic conformance TCK (`@sensigo/realm-testing`) forces any store to prove its declared fidelity is honest (a store that claims to persist a field but drops it fails conformance) and asserts `claimStep`'s single-owner guarantee. `JsonFileStore` declares the full set → zero behavior change locally. Prerequisite-hardening for pluggable/cloud run stores; the `claimStep` doc now states the cross-host single-owner obligation. (Partitioned artifact-reachability enforcement in purge/gc/export is tracked separately as #188 PR-3.)

### Changed

- **`append_trace` now rejects a terminal run (issue #187).** A late `append_trace` to a `completed`/`failed`/`abandoned`/`aborted` run returns a typed error (`report_to_user`) instead of writing unreadable WAL residue — closing the one orphan source correct purge ordering cannot reach (a WAL born after purge's snapshot).
- **The MCP server's `runStore` option now accepts any `RunStore` implementation (issue #188, PR-1 — internal/API-surface, non-breaking).** Was concrete `JsonFileStore`-only, which meant a Postgres/cloud-backed run store could neither satisfy the option type nor be injected at all. Artifact stores (the trace buffer, the failed-attempt sidecar) can now also be injected as objects, for backends that don't co-locate artifacts on the filesystem — with an explicit co-location contract (documented on `RealmMcpServerOptions`): inject BOTH artifact stores together (co-located with the run store's own domain), or use a `JsonFileStore` run store and let both be derived exactly as before. The local default is unchanged and byte-identical; a run store without a derivable path and no injected artifact stores now fails loudly at construction instead of silently losing every trace. Prerequisite for pluggable/cloud run stores — does not itself add any capability flags or gates (that is PR-2).

### Fixed

- **`realm run reclaim` now clears the reclaimed step's stale trace buffer (issue #198).** The `clearStaleWal` hook was inert (the CLI never passed a trace-buffer store); wiring it means a re-driven step starts from a clean buffer instead of inheriting a dead attempt's lines, and a failed clear now warns loudly instead of being silently swallowed (the #183 contract). Reduces how often #185's "may include a prior/concurrent writer" caveat fires.

---

## [0.25.0] — 2026-07-15

### Added

- **`EvidenceSnapshot.trace_summary.buffered_lines_adopted` (issue #185).** An optional count, present only when > 0, recording how many buffer/WAL lines a claiming execution adopted into its canonical trace — an honest signal that the trace may include observations from a prior or concurrent writer (the agent trace buffer has no single owner). Faithful per-writer separation via an optional client-supplied nonce is tracked as a follow-up (#197).

### Fixed

- **The agent trace buffer is no longer ownerless (issue #185).** A claiming execution's canonical trace now (1) always preserves the execution's own conclusion instead of letting older buffered lines truncate it out, (2) captures every buffered line present at settlement (closing a race that silently dropped a concurrently-appended line), and (3) carries an honest `trace_summary` caveat when it adopted buffered lines that may originate from a prior or concurrent writer — the engine no longer folds unattributable observations into a step's evidence while asserting single authorship. Faithful per-writer separation via an optional client-supplied nonce is tracked as a follow-up.

---

## [0.24.0] — 2026-07-15

### Added

- **`realm run gc` now also reaps run-less orphaned trace-buffer WAL and failed-attempt sidecar files (issue #163).** These are artifacts whose run record no longer exists — residue from a pre-#183/#184 purge or a manual `rm`, since `append_trace` always creates a run's record before its first WAL entry, so a live run's WAL/sidecar can never itself be run-less. Age-floored and dry-run-default, exactly like the existing atomic-write-temp sweep, and reported in a separate section alongside it. Fail-closed by construction: if the live-run-id enumeration fails for any reason (permissions, a torn mount), the orphan sweep aborts loudly and reaps nothing, rather than risk treating every live run's artifacts as orphaned. `.lock` directory reaping remains tracked separately (issue #164) — and `realm run gc` now exits non-zero when a sweep cannot complete (a failed reap, or an orphan-sweep enumeration failure that aborts it), matching `realm run purge`'s honest exit code, so a cron on a broken `runsDir` no longer reads success.

### Fixed

- **The store layer no longer conflates absence, unreachability, and corruption (issue #183).** `deleteAllForRun` (on `JsonFileStore`, `FailedAttemptStore`, and `JsonTraceBufferStore`), the run/pointer/WAL reads, and the WAL directory listing now treat only `ENOENT` as "not there" — idempotent, never an error. Any OTHER I/O errno (permissions, a read-only filesystem, a torn mount, disk failure) now THROWS a typed `ENGINE_ARTIFACT_DELETE_FAILED` error naming the failing artifact, instead of being silently swallowed and reported as success. This closes the `realm run purge` false-attestation bug: previously, if an artifact genuinely could not be deleted, `purge` would still report it as `purged` — the safety story `purge --force` (an irreversible, operator-invoked deletion) depends on now actually holds. Parse/JSON corruption (a torn WAL line, a garbage idempotency-key pointer) is unaffected by this change in one direction and improved in another: it still recovers (per-line skip, or self-healing to "absent") rather than throwing — but recovery is no longer silent, emitting a structured warning so an operator or log consumer can see it happened. A crash mid-write to a trace-buffer WAL file no longer discards the entire buffer — only the one torn line is skipped, and every entry recorded before the crash is preserved.
- **`realm run purge` no longer reports success while data remains, and can no longer destroy a run being resumed (issue #184).** `JsonFileStore.deleteAllForRun` now takes the same run-file lock `update()`/`claimStep()` already use and RE-VERIFIES the run is still terminal _under that lock_ — closing a real race where a concurrent `realm resume` could flip a run back to live between purge's selection and its actual delete, previously letting purge resurrect a live run with its WAL/sidecar/pointer already gone while still reporting `purged`. The idempotency-key pointer delete is now similarly key-locked, closing a second race where a concurrent supersede could repoint the key to a live successor between the read and the unlink. A run purge can't currently proceed for either of these reasons (a lock held by another writer, or a run no longer terminal) is now reported as `blocked`, not `failed` — neither halts a batch nor fails the command's exit code, since both self-heal (a live writer releases its lock; a stale lock is eventually stolen). The crash-anchor guarantee (the run record survives any earlier failure, so a crashed purge is always retried) is now enforced structurally by `purgeRuns`'s own control flow — the run file is deleted only after every other artifact store has succeeded — rather than by an array-ordering convention a future edit could silently break. Also fixed: the `bytes freed` total in `purge --force`'s report now counts only runs that were _actually_ purged, instead of summing every selected candidate regardless of outcome. **Operational note:** a purge cron that silently exited 0 on a broken `runsDir` will now exit 1 instead — that means it was quietly leaking artifacts; the error message names the file to fix. **Note:** an interrupted purge (the process killed mid-run, before it can release its lock) can now leave a `<runId>.json.lock` directory behind next to the run file — a clean, successful purge does not (its lock is released normally). `realm run gc` does not yet reap these; the companion issue #164 does, and ships in the same release as this fix.
- **`realm run export` now emits a self-describing bundle instead of all-or-nothing (issue #186).** `realm_export_version: 2` adds `complete: boolean` and `artifact_errors: Array<{ artifact, code, message }>`: an unreadable failed-attempt sidecar or WAL (a real I/O error, post-#183 — a genuine absence still yields an empty `[]`/`{}` and `complete: true`) no longer strands the operator with nothing. The run record and every readable artifact are still written to the bundle, `complete` is set to `false`, `artifact_errors` names which artifact failed and why, and the command prints an `⚠ INCOMPLETE export` warning and exits non-zero — the bundle is never withheld, only honestly marked. Only a genuinely unreadable run record (there is truly nothing to hand off) still produces no bundle at all. There is no `--allow-incomplete` flag: honesty is not opt-in. A `realm_export_version: 1` bundle predates these fields — its completeness is unknown to a reader.

---

## [0.23.0] — 2026-07-14

### Added

- **Structured loader-warning channel (issue #169).** The YAML loader's warnings — an unknown workflow/step key, an idempotent-but-inert flag, dual schema declarations — are now typed, code-tagged data (`LoaderWarning { code, severity, message, scope, key?, did_you_mean? }`) resolved through a code→severity policy, instead of fire-and-forget `console.warn`. This is what powers `--strict`, agent-facing diagnostics, and (as a tracked follow-up, issue #170) a future hard-reject expressed as a single, already-wired policy flip.
- **New public exports from `@sensigo/realm` (additive — nothing removed or changed).** `loadWorkflowFromFileWithDiagnostics` / `loadWorkflowFromStringWithDiagnostics` return `{ definition, warnings }` and print nothing, for callers that want to surface warnings themselves. Also exported: the diagnostics module itself — `DEFAULT_POLICY`, `resolveSeverity`, `findUnknownKeys`, `renderLoaderWarning`, and the `WarningCode` / `LoaderWarning` types. **Non-breaking guarantee:** `loadWorkflowFromFile` / `loadWorkflowFromString` keep their exact signatures and default `console.warn` behavior — existing callers need no change.
- **`realm workflow validate --strict` and `realm workflow register --strict` (issue #169).** Exit non-zero when any loader warning is present (unknown keys, a retry-without-timeout advisory, a sentinel-credential fallback); `register --strict` additionally refuses to persist the workflow. Opt-in CI enforcement — default (non-strict) behavior is unchanged: warnings still print, the command still succeeds.
- **"Did you mean…" suggestions on unknown keys (issue #169).** A close typo now gets a targeted suggestion — e.g. a mistyped `dependson` prints `⚠ step 'x': unknown key 'dependson' — ignored (did you mean 'depends_on'?)` — instead of just "ignored." Helps humans fix workflow YAML faster and lets an authoring agent self-correct.
- **Agent-facing structured diagnostics on `create_workflow` (issue #169).** The response envelope gains an additive `diagnostics?: LoaderWarning[]` field alongside the unchanged `warnings: string[]` — an authoring agent can now branch on `code`/`key`/`did_you_mean` instead of parsing warning text. An unrecognized step key is still only ever dropped and warned, never rejected; the workflow is created either way.

### Changed

- The YAML loader's internal parser is now pure — warnings are collected as data and handed to the caller, which decides whether to print them (the default, byte-identical behavior) or surface them structurally instead. No observable behavior change for existing callers.

### Fixed

- **An empty or whitespace-only `protocol.quick_start` no longer wipes the agent protocol's generated quick-start default (issue #178).** Whether authored directly in workflow YAML (`protocol: { quick_start: "" }`) or submitted via `create_workflow`'s `metadata.task_description: ""`, a blank value is now treated as absent instead of silently blanking the imperative "how to begin" instruction the driving agent reads from `get_workflow_protocol`. A genuinely non-empty value (including one with incidental surrounding whitespace around real content) is still used verbatim, unchanged.

---

## [0.22.0] — 2026-07-13

### Added

- **Workflow-level `description` is now a first-class field (issue #144 correction).** `#09-webhook-pr-review`'s example workflow already carried a top-level `description:` that `WorkflowDefinition` silently ignored — exactly the latent no-op the #144 unknown-key warning exists to expose. `description` is a clean, declarative complement to `protocol.quick_start` (what this workflow is for / when to use it, vs. imperative how-to-begin) — the two are never blurred, and there is **no synthesized default**: present → surfaced, absent → omitted, never fabricated. It's authorable in workflow YAML, drives the agent protocol (`get_workflow_protocol`), is settable via `create_workflow`'s `metadata.description`, and is echoed by `realm workflow validate`/`register`.

### Changed

- **`realm init` scaffold now sequences its two steps with `depends_on` (issue #144).** The generated `workflow.yaml` previously set `finalize`'s `execution: auto` with no `depends_on`, so it was eligible from run start and ran concurrently with `step_one` instead of after it — the scaffold's own steps didn't actually demonstrate sequencing. `finalize` is renamed to `step_two` and declares `depends_on: [step_one]`; the scaffold also drops the vestigial `initial_state`/`allowed_from_states`/`produces_state` fields (leftovers of an early scalar state-machine model removed when the DAG execution model — `depends_on` + the four step-sets — replaced it) and gains a comment blessing `depends_on` as the one sequencing model.

### Fixed

- **The YAML loader now warns on an unknown workflow or step key instead of silently dropping it (issue #144).** Previously any misspelled or vestigial field (e.g. a leftover `allowed_from_states`) was accepted and ignored with no signal to the author. Two new allow-lists (`KNOWN_WORKFLOW_KEYS`, `KNOWN_STEP_KEYS`) plus a compile-time drift guard against `WorkflowDefinition`/`StepDefinition` back this — a key not on the applicable list now prints `⚠ workflow '<id>': unknown key '<key>' — ignored (...)` or `⚠ step '<name>': unknown key '<key>' — ignored (...)` via the existing load-warning `console.warn` channel. Hand-authoring a runtime-only field (`schema_version`, `model`, etc.) also warns, since the loader silently overwrites it regardless. Non-breaking: still a warning, not a rejection — a hard-reject at the next major version is tracked separately (issue #170), as is a structured warnings channel / `--strict` (issue #169).

---

## [0.21.0] — 2026-07-12

### Added

- **Evidence export — `realm run export <run-id> [--out <path>]` (issue #159).** The read-only, evidence-preserving companion to `realm run purge`: archives a run's record, its failed-attempt sidecar, and any orphaned/in-flight WAL traces into one self-contained, human-readable JSON bundle (`{ realm_export_version, exported_at, run, attempts, attempts_capped, wal }`) — no tar/zip dependency. `attempts_capped` mirrors the sidecar's own truncation signal: `true` means the failed-attempt log hit its 256KB ceiling and later attempts were dropped at write time, so `attempts` is a prefix, not exhaustive — surfaced both in the bundle and as a warning printed at export time. Works on **any** run, not just terminal ones — exporting a non-terminal run prints a best-effort-snapshot warning (its artifacts are read at slightly different instants and may be mid-flight) but still produces the bundle, since export's highest-value use is handing off a _stuck_ run for debugging. Read-only and lock-free by construction: assembles the bundle purely from each store's existing public read methods, never writes into `runsDir`, never deletes anything, and refuses to overwrite an existing file at the resolved `--out` target. Deliberately excludes the idempotency-key pointer file (`keys/<hash>.json`) — a rebuildable index, not evidence; the key itself is already on the run record. CLI-only for v1, consistent with the `cleanup`/`purge`/`gc` operator family. Backed by a new `TraceBufferStore.readAllForRun(runId)` read-all method (implemented by `JsonTraceBufferStore` and `InMemoryTraceBufferStore`), torn-line-safe per WAL file. See [docs/reference/operating-runs.md](docs/reference/operating-runs.md#exporting-a-runs-evidence).

## [0.20.0] — 2026-07-12

### Added

- **Orphaned atomic-write temp sweep — `realm run gc` (issue #160, Phase 1).** The shared atomic-write primitive (`atomicWriteFile`, used for run records and idempotency-key pointers) writes a unique `.tmp` sibling then renames it over the target; a process dying mid-write orphans that temp permanently — and, for a key-pointer temp (`keys/<hash>.json.<pid>.*.tmp`), it isn't runId-keyed at all, so `realm run purge` can never reach it. `realm run gc --older-than <dur> [--force]` is a new, **CLI-only**, **dry-run-by-default** sweep that reaps them: top-level `runsDir/*.tmp` plus one level into `runsDir/keys/*.tmp`. `--older-than` has **no default** (omitting it is an error) and a **1-hour floor** enforced inside the pure `sweepOrphans` function itself, so no caller can reach a delete below it. Per-candidate handling is `lstat`-typed and conservative: a symlink is never unlinked or followed; a `*.tmp` that turns out to be a directory (or other non-regular entry) is reported as a loud failure, never silently swallowed; a benign vanish (ENOENT, e.g. a concurrent sweep) is bucketed `already_gone`, never `failed`; a future mtime is skipped. Reaping a `.tmp` is unconditionally safe by construction — an interrupted `rename` on an unlinked temp only ever produces a spurious write error, never a torn target file. The report always names the residue classes `gc` deliberately does **not** reap — orphaned `.lock` dirs (deferred, issue #164) and run-less `trace-buffer-*.jsonl` WAL files (issue #163) — so their presence isn't mistaken for a bug. A documented no-op on Windows (`atomicWriteFile` never produces a temp there). `cleanup`/`purge`/`gc` are now the three hygiene verbs under `realm run`. See [docs/reference/operating-runs.md](docs/reference/operating-runs.md#garbage-collection-orphaned-atomic-write-temps).

## [0.19.0] — 2026-07-12

### Added

- **Operator run-purge — `realm run purge` (issue #107).** Realm had no run-deletion primitive: `cleanup`/`abandon` only mark a run terminal, so a terminal run's on-disk artifacts (`<id>.json`, its idempotency-key pointer, `<id>.attempts.jsonl`, orphaned `trace-buffer-<id>-*.jsonl` WAL files) accumulated forever. `realm run purge [<id>] [--older-than <dur>] [--workflow <id>] [--force]` is a new, **CLI-only** (never an MCP tool), **dry-run-by-default**, **terminal-only** deletion of a run and every co-located artifact. Never deletes a non-terminal or `gate_waiting` run. Claim-state handling is mode-aware: a future-deadline (`healthy`) claim is never purged in either mode (no override — a runner is provably still live); an indeterminate-age (`claim_unknown_age`, no deadline recorded) claim — load-bearing for `abandoned` runs, which do not clear `claims` — is skipped with a warning in a batch/`--older-than` sweep, but purgeable via an explicit single-run `--force` naming that exact run. Batch mode reports continue-on-error as `{ purged, already_purged, failed }` (a concurrent double-purge is `already_purged`, never `failed`) plus a resumable-run count, since purging a `failed`/`abandoned` run destroys its `realm resume` path permanently. Backed by a new `PerRunArtifactStore` marker interface (`deleteAllForRun(runId, dirEntries?)`) that `JsonFileStore`, `FailedAttemptStore`, and `JsonTraceBufferStore` each implement for their own artifacts only — the `RunStore` interface itself is unchanged; a Postgres store will implement the marker orthogonally. Age-only in v1 (size/count retention selectors are a deferred fast-follow). See [docs/reference/operating-runs.md](docs/reference/operating-runs.md#purging-runs-permanent-deletion).
- **`JsonTraceBufferStore` is now exported from `@sensigo/realm-mcp`** (public-API widening, issue #107) — needed by the `realm run purge` CLI command to construct the trace-buffer artifact store directly.

## [0.18.0] — 2026-07-11

### Added

- **`when`-driven and cascade step skips are now observable (issue #111).** Runs record a `skip_details` map explaining every skipped step — a false `when` (with the expression, each leaf, and its resolved value, so a field-name typo that silently resolved to `undefined` is now visible), an unsatisfiable `trigger_rule` (the rule + the blocking deps), or a handler/guard abort. Surfaced via `get_run_state` and `realm inspect`. Additive and back-compatible: `skipped_steps` is unchanged, legacy runs read fine, and a false `when` still completes the run (observability, not a new failure).

### Fixed

- **`depends_on` cycles are now rejected at load time (issue #153).** A transitive `depends_on` cycle (`a → b → a`, or longer) previously loaded successfully — the loader validated dependencies only one hop at a time, with no graph traversal. At runtime the cyclic steps were mutually ineligible forever, and once the acyclic steps finished, the run silently sealed `completed` with the stranded steps in no step set and zero evidence — a silent-wrong-completion bug. `realm workflow validate` (and every workflow-loading command) now fails loud with a clear error naming the participating steps, before a run is ever created. Detection-only — no runtime, eligibility, or seal behavior changed.
- **Precondition and guard `resolved_value`s are now bounded and scrubbed like every other durable evidence value (issue #154).** `precondition_trace[].resolved_value` and guard `abort_unless` results (surfaced in `aborted_at.conditions` and a passing guard's recorded evidence) previously stored the raw comparison operand verbatim — a large or PII-bearing value landed unbounded in the durable, inspectable run record. Both now route through the same `boundResolvedValue` helper #111 introduced for the `when`-skip trace: oversized strings/objects are capped at 500 characters, emails are scrubbed to `[REDACTED_EMAIL]`, and scalars (numbers, booleans, `null`) pass through byte-unchanged. Consistency hardening only — no verdict, resolution-error, or pass/abort behavior changed.

## [0.17.0] — 2026-07-11

### Added

- **`GorgiasAdapter` list results now include `has_more`.** `list_tickets`/`list_customers` responses carry a derived `has_more` boolean (from `meta.next_cursor`) alongside the raw `data`/`meta`, so callers can detect further pages without hand-parsing the cursor.

### Changed

- **`GorgiasAdapter` list ops reject a non-scalar filter param.** Passing an array/object as a `list_tickets`/`list_customers` query param was silently dropped (a silently-lost filter → over-broad results); it now throws `ADAPTER_VALIDATION_FAILED`. `null`/`undefined` still omit the param.

### Fixed

- **`GorgiasAdapter` surfaces a redirect on a write.** A 301/302 on a `POST`/`PUT` could silently downgrade the method to GET; write ops now refuse an unexpected redirect loudly. GET ops still follow redirects (unchanged).
- **Atomic writes now cover the workflow registry (issue #130).** `registrar` (`register()`) and the `migrate` command wrote the registry with non-atomic `writeFileSync` (truncate-then-write), so a concurrent unlocked reader (`get`/`list`/`loadWorkflow`) could tear-read a half-written registry file — the same class as the v0.16.0 run-store fix, for `~/.realm/workflows/`. Both now write via the shared `atomicWriteFile` (unique temp + POSIX `rename`; win32 passthrough), extracted to `store/atomic-write.ts` and covered by a structural anti-recurrence guard.
- **`JsonFileStore.save()` now holds the file-path lock (issue #131).** `save()` was the only run writer not acquiring the `proper-lockfile` per-path lock that `update()`/`claimStep()` hold; its create-if-absent contract made a lost-update unreachable today, but the asymmetry was a latent trap. Its read-check-write is now serialized under the same lock. No behaviour change to `save()`'s create-if-absent / version-conflict semantics.
- **`NotionAdapter` now conforms to the rate-limit / `retry_after` contract (issue #15).** On HTTP 429 it emits `agentAction: 'wait_and_proceed'` with a top-level `retry_after` (from the `Retry-After` header, or a new `defaultRetryAfterSeconds = 30` tier-3 fallback), matching the other four service adapters and the engine's auto-retry chain. Previously it emitted `wait_for_human` and buried the delay in `details.retryAfterSeconds`, so the header value was dropped and a rate-limited Notion step could wedge on a human instead of auto-retrying.

## [0.16.0] — 2026-07-10

### Added

- **Runner-liveness reclaim recovery — Phase 1 (issue #101).** Closes the _after-claim wedge_: a step pinned in `in_progress_steps` because its runner died after `claimStep` but before settling (the v0.15.0 finalizer crash-wedge is an instance). Every wedge is now **always detectable** and **recoverable by a deliberate per-step act** — no new run phase, no daemon, no background sweep.
  - **Per-claim liveness clock.** A new additive-optional `claims?: Record<string, { deadline: string | null }>` on `RunRecord` is written ATOMICALLY in `claimStep` (the same write that adds the step to `in_progress_steps`) and deleted when the step settles. `in_progress_steps` stays authoritative for eligibility; `claims` is advisory metadata for detection/reclaim. A **concrete deadline** is set only for a reliably time-boundable claim — an `execution: auto` (handler) step in a workflow with **no** finalizer steps; agent steps and any step in a finalizer-bearing workflow get `deadline: null`.
  - **Always-on 3-state detection** (definition-free — reads the stored deadline): `healthy` (deadline in the future), `claim_stale` (deadline passed → likely-dead runner), `claim_unknown_age` (no deadline: agent / finalizer-bearing / legacy run — detect-only, never auto-reclaimed). Surfaced by `get_run_state` (`next_actions_status`, carved out of the `ok` fall-through), `realm run list --stuck` (now also flags claimed-but-idle runs, labeled with the claim state), and `realm run agent`/`listen` on attach (prints the wedge + the exact reclaim remediation before exiting — never silently parked).
  - **`realm run reclaim <run-id>`** — DRY-RUN by default (lists each in-progress claim with its state, deadline, and the per-step remediation; no mutation). `realm run reclaim <run-id> --step <name> --force` moves the stale claim out of `in_progress_steps` so the step becomes eligible again and the next driver re-drives it. At-least-once: the re-driven step's side effects may repeat — `--force` + a loud warning is the deliberate human gate. Loud-fails on a store that declares `!persistsClaims`.
  - **Recovers the finalizer crash-wedge end-to-end:** reclaiming the pinned domain step of a run that crashed mid-`buildFinalizedSeal` lets the re-drive re-reach the seal and run the finalizers.
  - Engine `reclaimStep` is a version-CAS operation (sibling of `abandonRun`, via `store.get`/`store.update` — not a new store CRUD method) that **re-evaluates staleness on a CAS mismatch** (it never blindly re-removes a claim a live driver just re-claimed). Per-claim, not per-run: a dead non-gated sibling on a `gate_waiting` run is reclaimable; the open-gate step itself is refused. `RunStore` gains one additive member, `persistsClaims: boolean` (`JsonFileStore`/`InMemoryStore` return `true`).
  - **Detection surfaces a wedged sibling on a `gate_waiting` run (fan-out).** Under fan-out a run can be `gate_waiting` (an open gate on one branch) yet carry a crashed non-gated claim on another. `realm run list --stuck` now also flags such runs (labeling the offending non-gated claim, never the gated step), and `get_run_state` adds an advisory `stuck_claims` field surfacing the non-healthy non-gated in-progress claims on every non-terminal run — while `next_actions_status` stays `awaiting_human` on the gate path (drivers key on it) and the `pending_gate` step is never treated as a wedge.
  - Bounded-time / automatic recovery (a cron + an advisory `idempotent:` hint) is explicitly **out of scope for Phase 1** — detection is always-on so nothing is silent; recovery is a deliberate human act.
- **Runner-liveness reclaim recovery — Phase 2: opt-in bounded-time auto-reclaim (issue #101).** Builds on Phase 1. An advisory per-step **`idempotent: true`** hint (valid only on `execution: auto` steps; inert — and warned at load — in finalizer-bearing workflows) opts a step into batch auto-reclaim. `realm run reclaim --all [--workflow <id>] [--older-than <dur>]` is a **DRY-RUN by default**; `--all --force` auto-reclaims (one CAS per claim, continue-on-error) **only** claims that are ALL of: author-declared `idempotent`, carrying a **concrete past `deadline`** (`claim_stale`), and **not** the gated step. `claim_unknown_age` (agent / finalizer-bearing / legacy — no concrete deadline), non-`idempotent`, healthy, and gated claims are **structurally excluded** and remain per-step `--step <name> --force`-only — so the finalizer crash-wedge (`deadline: null`) is never cron-touched (intended). `idempotent` is advisory-widen-only: it never forces a fail-seal or changes execution. Operator recipe (opt-in, daemonless — **not** an engine daemon): `*/15 * * * * realm run reclaim --all --older-than 30m --force` — **this re-executes every past-deadline `idempotent`-declared handler at-least-once with NO per-step human judgment; enable only if those handlers are genuinely idempotent.**
- **Recoverable incapability (issue #134).** A missing handler/adapter mid-run no longer terminal-burns the step into `failed_steps` (permanently un-reclaimable). When an `execution: auto` step's handler/adapter is **not registered** in the executing runner's registry, the engine now **settles the step recoverably**: it is removed from `in_progress_steps` (claim omitted in the same write), **not** added to `failed_steps`, the run is **not** terminal-sealed, and a `capability_blocks` marker (additive-optional `RunRecord` field, keyed by step) is recorded — so the step returns to the eligible set and a correctly-provisioned runner reclaims it by re-executing.
  - **New discriminating error codes** `ENGINE_HANDLER_NOT_REGISTERED` / `ENGINE_ADAPTER_NOT_REGISTERED` are minted at the not-registered throw sites ONLY. The pre-existing `ENGINE_HANDLER_FAILED` / `ENGINE_ADAPTER_FAILED` (handler ran-and-threw, service-not-found, adapter runtime, `ADAPTER_OP_UNSUPPORTED`) stay **terminal** — a genuine failure still fails the run. The recoverable envelope carries `error_code` so drivers branch structurally, not on message text, and maps to `agent_action: 'report_to_user'` (non-terminal), not `stop`.
  - **Definition-free detection + surfacing.** A pure `findCapabilityBlockedSteps(run)` (reads only `capability_blocks` + the four step sets; a settled step self-suppresses, so clearing the marker is hygiene not correctness) drives: `get_run_state` — a new `next_actions_status: 'blocked_on_capability'` (precedence `awaiting_human > blocked_on_capability > claim_stale > auto_pending/ok`) + a `capability_blocks` advisory array (coexists with `stuck_claims`; fires on the `workflow_unresolved` path and behind a healthy in-progress sibling); `realm run list --stuck` — flags a blocked step even behind a healthy sibling (fan-out mask fix), naming the missing requirement; `realm run agent` — on attach, capability-aware guidance (add the missing handler/adapter and re-attach) instead of a bare `✗ Step failed`. A pure-MCP consumer recovers a block by calling `execute_step` on the step named in the advisory.
- **Start-time capability warning (issue #134).** Run creation now **warns (never refuses)** when the effective runner registry can't satisfy the workflow's `execution: auto` handlers/adapters, phrased advisorily ("if reached, this step will block recoverably — load the missing extension"). Emitted at every run-creating path — `start_run` (rides `warnings[]`), `start_run_batch` (per item, workflow-invariant, caveated "the driving runner may differ"), `realm run`, and `realm run agent` (create path only; the `--run-id` attach path is intentionally N-A). Pre-flight shares the exact `unmetCapabilities` derivation the mid-run settle uses (via `requirementForStep`), with a hard `?? createDefaultRegistry()` fallback so a filesystem-only workflow with no supplied registry never false-warns. A behavioral enumeration test partitions every `RunStore.create` site into WARNED / N-A-with-reason, failing loudly on a new unclassified create path.
- **Default execution timeout for `auto` steps.** Every adapter/handler step is now bounded by `timeout_seconds` or a generous **3600s default**, turning an indefinite hang into a loud terminal `STEP_TIMEOUT`. `timeout_seconds` is now validated (positive integer) and the effective timeout is surfaced in step evidence.

### Changed

- **Test suite is now reliable-by-construction under parallel turbo.** `turbo run test` ran all four test-having packages at once with no concurrency cap, and each `vitest run` forked ≈`cores` workers → ≈ packages × cores competing forks (≈3–4× CPU oversubscription), so against vitest's 5s `testTimeout` the starved forks intermittently timed out (a diverse batch failed together, clean on isolated re-run). Fixed structurally with a machine-invariant resource budget: a new root `vitest.config.ts` (`maxWorkers: '50%'`, plus pinned `pool: 'forks'` / `isolate: true` / `testTimeout: 5000` / `retry: 0` — the verified vitest 4.1.8 defaults, made explicit as future-flip guards) paired with `turbo run test --concurrency=2` in the root `test` script → `2 × 0.5·C = C` (exactly full subscription, zero oversubscription, on any core count). No retry (a real hang still fails at 5s — the signal stays honest) and no test-file changes. Test-infra only; no product code.
- **A timeout consumes no retry attempts and fails the step terminally** (unchanged for authored timeouts; now also applies to the default). Steps with a `retry:` block relying on retrying a _slow_ attempt should declare a suitable `timeout_seconds`; `workflow validate` flags this. Agent steps are unaffected (bounded separately by `tool_timeout`). Finalizers keep their drain ceiling.

### Fixed

- **Slack gate replies are now reliably delivered (and submit failures surfaced).** `handleBidirectionalGate` dispatched candidate processing fire-and-forget at both the Socket Mode and Events API sites, so on a run-completing gate the confirmation reply could be truncated by `process.exit` before it flushed. In-flight candidate processing is now **tracked at both dispatch sites** and **drained (bounded by `DRAIN_TIMEOUT_MS = 2000`, timer cleared) in the `finally`** before the handler returns — the reply is guaranteed sent, while a hung Slack can never stall the run loop. A failed gate submit (an error envelope from `submitHumanResponse`, or an unexpected throw) now posts **one** operator-facing error reply and, deliberately, does **not** resolve or abort the gate (it stays open for retry / the terminal fallback) — previously a failed submit was silently `console.warn`-swallowed while a false confirmation was still posted. Test-infra: the two formerly-flaky bidirectional-gate tests are now deterministic (the `setTimeout(50)` wall-clock barriers are removed; the drain guarantees replies have landed), with added Socket-Mode, bounded-drain, and submit-error coverage.
- **JsonFileStore now writes run and key-pointer files atomically** (unique temp + POSIX `rename`), eliminating a torn read (`Unexpected end of JSON input`) that could hit any concurrent unlocked reader (`get_run_state`, `list`, gate poll loops) during a write. Reads stay lock-free. On Windows the store falls back to the prior non-atomic write (POSIX atomicity only).
- **`realm agent` drives Claude-backed agent steps robustly.** The Anthropic provider now offers a schema-typed `__realm_submit__` tool (at `tool_choice:'auto'`, so reasoning is preserved) and falls back to a fence/preamble-aware JSON extractor, eliminating the parse-failure strands from Claude's fenced/prefaced JSON. Agent steps declaring an `output_schema` now have that schema routed to the provider (previously only `input_schema` was). The extractor also hardens the OpenAI/reasoning providers' final-answer parsing.
- **`GorgiasAdapter.get_messages` now fetches per-ticket threads reliably.** `get_messages({ ticket_id })` previously read from the flat `GET /messages?ticket_id=` collection filter, which Gorgias returns inconsistently (0, 1, or all messages for the same request) — silently truncating multi-turn threads. It now uses the authoritative per-ticket endpoint `GET /tickets/{id}/messages` (the flat `/messages` path is retained only for the `ticket_id`-omitted global scan). Return shape (`{ messages, truncated }`), pagination, `limit`, `order_by`, and `cursor` are unchanged. **Behaviour change:** callers now receive the full thread; any consumer that implicitly relied on "latest message only" should select the last item after ordering (or use `ticket.last_message_id`). For a `ticket_id` fetch, the previous default silently capped the thread at 30 messages; a no-limit fetch now returns the complete thread, guarded by a 500-message default against a pathological thread — an explicit `limit` is honored as given (the caller owns the size/cost tradeoff). The `truncated` flag is now **honest**: previously it reported `false` even when messages were dropped within a single page (checking for API exhaustion before accounting for the limit); it now reports `true` whenever any returned message was excluded for lack of room.
- **`GorgiasAdapter` error responses are now length-capped and email-redacted** before being attached to `error_details`, preventing customer PII in an API error body from leaking into the response envelope/logs.
- **Adapter aborts map consistently to `STEP_ABORTED`.** The Slack adapter (was generic `ADAPTER_REQUEST_FAILED`) and the file adapter (which now threads the abort signal into its read) join every network adapter in surfacing an aborted request as `STEP_ABORTED` — so a timeout/cancellation is reported uniformly regardless of adapter.
- **`claim_stale` detection no longer fires prematurely on a retrying step (issue #101).** The claim-liveness horizon bounded a single attempt; a step with a `retry:` block has a worst-case wall-clock of `max_attempts × per-attempt-timeout + backoffs`, so a legitimately-retrying step could be labeled `claim_stale` (and, if `idempotent`, become eligible for a premature `--all --force` re-drive) while still on an early attempt. The horizon now accounts for `max_attempts` and the declared backoff schedule. Non-retry steps are unaffected.

## [0.15.0] — 2026-07-07

### Added

- **`execution: finalizer` step class — a workflow-level try/catch/finally.** A finalizer is an engine-run step the engine drains as the final steps before it seals a run, matched to the run's terminal outcome via a required `on_outcome:` matcher (`FinalizerTrigger | FinalizerTrigger[]`, where `FinalizerTrigger = 'complete' | 'fail' | 'abort' | 'always'`, OR-membership). `complete` = the success/`try` arm, `fail`/`abort` = the `catch` arm, `always` = the `finally` arm. At each terminal transition the engine drains the matching finalizers **in-memory** — outcome-specific finalizers first (declaration order), then `always` finalizers (declaration order, so `finally` runs last) — each **at most once per run**, then performs the run's existing single seal write. Realm owns only _which_ finalizers run, _when_, in what _order_, and _once_; what a finalizer does internally is the workflow developer's business (it runs its `handler` through the injected registry exactly like any other handler step).
  - **Handler-only in v1.** Allowed fields: `description`, `handler`, `on_outcome`, `timeout_seconds`. The loader rejects (per offending field) `depends_on`, `trigger_rule`, `abort_unless`, `abort_message`, `output_schema`, `agent_profile`, `tools`, `uses_service`, `service_method`, `operation`, `input_map`, `when`, `retry`, and any human-gate `trust`. `on_outcome` is required, non-empty, and every value must be a known trigger; `on_outcome` is rejected on any non-finalizer step; a step whose `depends_on` names a finalizer is rejected (would deadlock); a workflow of only finalizers is rejected.
  - **Failure is non-fatal and never changes the run outcome.** A finalizer that throws, times out (`timeout_seconds`, default 30s), or returns `{ abort }` is recorded in `failed_steps` with evidence, but never mutates `aborted_at`/`terminal_reason`/`terminal_state` and never un-terminates the run — the drain continues to the next finalizer. Finalizers are held out of the DAG: they never appear in the agent-eligible set, are never `execute_step`-able, and are excluded from DAG-completion accounting.
  - **Operator-abandon runs no finalizers** (a kill runs no `finally`), matching every runtime.
  - Workflows that declare no finalizers are byte-identical to the prior engine (zero-finalizer fast path).
  - **Gate-completed runs now fire their finalizers end-to-end.** The resolved project extension registry is threaded into `submitHumanResponse` at every gate-resolution driver — `realm run` (interactive loop), `realm respond` (`respondToGate`, with `--project`/`--extensions-module` and an injectable registry), the MCP `submit_human_response` tool (via `registry`/`registryProvider`, mirroring `execute_step`), and the Slack auto-resolver (`agent`/`listen` daemon) — so a workflow with a **gate** and a finalizer whose handler is a **project handler** runs that finalizer when resolving the gate completes the run, exactly as a normally-completing run does. (The engine gate-completion drain already honoured `SubmitGateOptions.registry`; no driver had been supplying it.) `@sensigo/realm-testing`'s `createGateResponder` now accepts an optional trailing `registry` argument (additive, backward-compatible) so gate-completed runs fire finalizers with project handlers in tests too.

### Fixed

- **Integer-like step names are now rejected by the loader** (names matching `/^\d+$/`). JS object iteration reorders integer-like keys ahead of insertion order, which would silently break the declaration-order guarantees the eligibility loops and the finalizer drain rely on (both iterate via `Object.entries`).
- **Guard-completion `context_hint` mislabel.** A passing guard that completed the run was described as "failed with a resolution error"; the three terminal guard outcomes (aborted / completed / resolution-error) are now labeled distinctly.
- **Protocol generator mis-briefed engine-run steps.** `guard` and (now) `finalizer` steps were briefed to the agent as "YOU execute this step"; they are now described as engine-run with an explicit "do NOT call `execute_step`" instruction.

---

## [0.14.1] — 2026-07-06

### Fixed

- **Orphaned deployment manifest is now a loud error** (#123). A `realm.yaml` placed in the span `[source_dir, trust_root)` — the workflow directory or an intermediate directory below the resolved deployment root — was silently ignored (manifests load only from `<trust_root>/realm.yaml`), giving a confusing downstream `adapter 'X' not registered` at execution time and no signal at all under validate/sentinel/fixture paths. Every workflow-loading command now scans that span and throws before run creation, naming the orphaned path(s), the resolved trust root, and the fix. Detection-only: manifest loading stays strict-single-location. A manifest _above_ the trust root (monorepo-root case) is intentionally not scanned. **`realm workflow validate` now also surfaces this** — a misplaced `realm.yaml` may turn a previously-green validate red; that is correct topology reporting (the manifest was never being loaded), not a regression.

---

## [0.14.0] — 2026-07-05

### BREAKING

- **The legacy env-gated adapter tier in `realm agent` is REMOVED** (completes #120): `GITHUB_TOKEN`/`SLACK_WEBHOOK_URL` no longer auto-register adapters. Declare adapters in your deployment manifest (`realm.yaml`) instead.
- **`services.auth.token_from` is REMOVED** from workflow YAML (permanent targeted rejection with a migration message); the engine injects no auth — credentials bind at adapter CONSTRUCTION time in the manifest. `ExecuteStepOptions.secrets`/`executeChain({secrets})` and core `loadSecrets`/`resolveSecret` are gone.
- **`createDefaultRegistry()` is filesystem-only** — the env-read SlackAdapter registration is gone; `slack` comes from the manifest catalog.
- **`RealmMcpServerOptions.secrets` is REMOVED** (breaking type; realm-cloud call site verified unaffected).
- **Gate-notifier config moved to the manifest** (`notifiers.slack_gate`) — the nine `SLACK_*` env reads in `realm agent` are deleted; gate presence = manifest presence. `events_port` is now per-project (no more one-global-port contention).
- `ExtensionRegistry.clone()` removed (existed solely for the deleted tier); `services:` entries are now schema-validated with a closed key set.

### Added

- **Deployment manifest** — `<deployment root>/realm.yaml` (Ajv-strict, `version: 1`): adapter construction via a **built-in catalog** (github, slack, http, airtable, gorgias, shopify, notion, parcelpanel + config-less filesystem/mock) or custom **factories** (`use: ./path.js#Export`, contract `({ id, config }) => instance`), handler/processor construction config, and gate notifiers. Manifest names and workflow-declared extension exports share one namespace/collision map.
- **Declared secret sources** — `${secret:NAME}` bindings (composite refs, `$$` escape) resolved from `secrets.sources` (default `[dotenv]`, `env` opt-in, declared order = precedence); dotenv parsed without touching `process.env`; ONE aggregated unresolved-refs error naming every binding site; constructor errors redacted (secret values never appear in logs/errors/drift records).
- **Anchors** — registered workflows anchor at their stored trust_root; agent-created/from-string definitions anchor at the daemon's `--project` root (cwd default for `agent`/`run`/`serve`; **`realm mcp` requires explicit `--project`** — its cwd is client-controlled, a recorded security decision).
- **Hot rotation** — a memory-only freshness hash over manifest+dotenv bytes is re-checked per run-start: dotenv secret rotation reaches the next run WITHOUT a daemon restart (the rebuild resets that entry's rate-limiter buckets; module code stays restart-required; concurrent rebuilds race benignly last-wins). Rotation mints zero drift entries; an edited manifest IS drift (`manifest.content_hash` joins the identity compare set; referenced secret NAMES are recorded, never compared, never values).
- **Sentinel secret mode** — `validate`/`test` run with labeled sentinel credentials (constructor failures downgrade to warnings); `register`/`watch` degrade-with-WARN when sources are unavailable; execution paths always require real resolution. `realm test` fails a fixture the first time a secret-bearing handler executes (never silently real, never fake-credential passes).
- **Manifest-secret trace redaction** — `realm agent` masks manifest-resolved secret VALUES in provider-loop tool results and tool errors (combined with the process.env pass, deduped, longest-first — fixing the fragment-leak wart when a short value sits inside a longer one). Literal-value masking only: encoded/derived forms are not caught, and handler step outputs are recorded verbatim (never return secrets from handlers). `inspect --check-drift` now also recomputes the recorded manifest's content hash (same/DIFFERS/MISSING). Secret-bearing manifest PROCESSORS are poisoned in `realm test` symmetrically to handlers.
- chore: pre-commit guard rejecting raw control bytes in source files (lefthook), after two raw-NUL near-misses.
- `realm init` scaffolds `realm.yaml` + an aligned `.env.example`; `registry.sample.js` demonstrates the factory contract. Examples 07/08/09 ship minimal manifests (09 demonstrates `notifiers:`). New docs: `docs/reference/deployment-manifest.md`.

---

## [0.13.0] — 2026-07-05

### Added

- **First-class project extensions** (issue #117). Workflows declare custom adapter/handler/processor modules in YAML — `extensions: <relative path> | <relative path>[]` — and every step-executing or config-validating entry point (`run`, `agent`, `listen` children, `serve`, `mcp`, `test`, `validate`, `register`, `watch`) resolves them through ONE shared loader. Consumers no longer need bespoke MCP wrapper servers.
  - **Core (`@sensigo/realm`)**: `extensions` schema (relative-only; string-based loading rejects the key — no directory context); `loadWorkflowFromFile` stamps `source_dir` + `trust_root` (nearest `package.json`/`.git` ancestor) on the definition — core resolves PATHS only, never imports modules; `ExtensionRegistry.has()`/`names()`; new `ExtensionManifest` type; the adapter-not-registered error now hints at `extensions:` when the definition declares none.
  - **CLI (`@sensigo/realm-cli`)**: `loadProjectExtensions()` — realpath containment within the trust root, duck-typed validation of the declarative default export (`{ adapters?, handlers?, processors? }`), collision policy (built-in override → WARN; duplicate across modules → ERROR), jiti-from-consumer-project for `.ts` modules, process-lifetime registry cache (restart to pick up module changes). `--extensions-module <path>` repair/override flag on `agent`, `run`, `serve`, `mcp`, `validate`, `test`. `agent --run-id` failure semantics: pre-execution extension-load failure writes `terminal_reason: 'extensions_load_failed'` (re-attach clears exactly that reason and retries); in-flight runs are never mutated by a failed attach.
  - **MCP (`@sensigo/realm-mcp`)**: `RealmMcpServerOptions.registryProvider` — per-definition registry resolution awaited BEFORE `runStore.create` in `start_run`/`start_run_batch` and before execution in `execute_step` (provider wins over `registry`). `create_workflow` rejects `extensions` (register-time, operator-only).
  - **Testing (`@sensigo/realm-testing`)**: `RunFixtureTestsOptions.extensions` — extension handlers/processors run REAL in fixtures; every extension adapter the fixture does not mock gets a tripwire that fails the fixture (in both the execution-loop and dispatcher-fallback paths) and enumerates unmatched mock keys.
  - Docs: new `docs/reference/project-extensions.md` (module contract, precedence, trust model), plus `yaml-schema.md` / `cli-commands.md` sections.
  - **`ExtensionRegistry.clone()`** — shallow-copies the extension instances with a fresh rate-limiter map; `realm agent` composes its per-run registry (legacy env-gated tier) on a clone, so shared loader-cache entries are never mutated.
  - **Extension-code drift evidence** (issue #119). Every run of an extension-declaring workflow records the identity of the code that executed it, captured at module-LOAD time: per-module sha256 entry hashes plus a versioned deterministic `dir_tree_v1` directory fingerprint (node_modules/.git excluded, symlinks skipped, sorted, capped with deterministic truncation), labeled advisory signals (`package_version`, `git_head` — fs reads only), and override/error flags. Recorded as an append-on-change `RunRecord.extension_identity` history via the execution loop's lazy write (CAS loser retries once then logs-and-drops); `realm agent --run-id` WARNs on divergence (never gates; no pre-claim write); `extensions_load_failed` writes carry an `error` identity entry; `realm run inspect` renders the history and `--check-drift` recomputes the last entry against disk under its RECORDED rules with pure hashing (read-only commands never load project code). JSON-file-store-only until external stores round-trip unknown optional RunRecord fields.
- **`realm init` scaffolds project-extensions templates** — a commented `extensions:` line in the generated workflow.yaml and a `registry.sample.js` with the declarative contract shape (nothing registered by default).

### Deprecated

- **Env-gated adapter registration in `realm agent`** (`GITHUB_TOKEN`/`SLACK_WEBHOOK_URL` auto-registering github/slack). A deprecation warning now fires when the tier is used; removal targeted for v0.14.0 — declare these adapters in a project extensions module instead (#120).

### Changed

- **`realm listen` no longer re-registers workflows per webhook.** Routed workflows are registered ONCE at startup (the per-webhook `workflowStore.register` silently reverted fresher registrations). Restart `realm listen` after re-registering a workflow. Startup also fail-fast loads each routed workflow's extension modules (imported in the listen parent).
- **`realm serve` constructs ONE workflow store per process** (was one per request). `JsonWorkflowStore.get()` re-reads from disk per call, so the shared instance introduces no staleness.

---

## [0.12.1] — 2026-07-04

### Fixed

- **`realm-mcp` bin entry exited silently when invoked via npm/npx bin shims** (`npx @sensigo/realm-mcp`, `node_modules/.bin/realm-mcp`). The entry-point guard compared `import.meta.url` against `process.argv[1]` with a string-suffix check; bin shims are symlinks, so `argv[1]` held the symlink path while `import.meta.url` held the resolved target — the guard never matched and the process exited 0 without connecting the stdio transport. The guard now realpath-resolves both sides. Direct `node dist/server.js` invocation and library import behavior are unchanged; all three invocation modes are covered by spawn-based regression tests. (PR #115)

---

## [0.12.0] — 2026-06-30

### Changed

- **BREAKING — corrected `when` absent-operand semantics.** When a `when` leaf's left-hand path is unresolved, the engine no longer lets `undefined` flow into the comparison (which made `undefined != null` → `true`, so a clause mis-fired). New per-operator behavior on an **absent** LHS: `== null` → **true**, `!= null` → **false** (presence tests, loose null), `!= '<non-null>'` → **false** (was `true`), relational `> < >= <=` → **false**; equality/relational on a **resolved** LHS is unchanged. A **present-`null`** LHS with a relational op is now **false** (numeric guard) instead of `true` (the old JS `null → 0` coercion). Symmetric `undefined → false` is deliberate. (External consequence: `run.params.mode != 'shadow'` now skips when `mode` is absent rather than firing — safe in practice; an external-workflow concern.)
- **BREAKING — compound `when` strings are rejected at load.** `when:` never supported boolean composition; a compound string like `"A == x and B != y"` previously misparsed silently (latched a stray operator → always-true). It is now a loud, actionable load error pointing to the list form. The same load rejection now also applies to compound `abort_unless` / `preconditions` leaves (previously silently mis-evaluated; zero such clauses in known workflows).

### Added

- **`when: string[]` (implicit AND).** `when` is now `string | string[]`; an array ANDs its leaves (mirrors `abort_unless`). An empty array is a load error. `any`/OR is not added.
- **Load-time condition validation across `when` / `abort_unless` / `preconditions`** via a shared zero-dependency quote-aware splitter (`comparison-expr.ts`): every leaf must be a single comparison (or, for `when`/`abort_unless`, a bare path) with a path-shaped LHS — compound / multi-operator / non-path leaves are rejected with actionable errors. The same splitter is used at runtime, so validation and evaluation never diverge.
- **`when` direct-`depends_on` reference check (load-time).** A `when` leaf's `step.field` must reference `run.params.*` or a step in that step's direct `depends_on` (one-hop) — a mistyped/undeclared step name is now a load error.

---

## [0.11.0] — 2026-06-27

### Added

- **`agent_step_attempt_failed` stderr telemetry** — when an agent's `execute_step` output fails pre-claim schema validation (`VALIDATION_INPUT_SCHEMA` / `VALIDATION_OUTPUT_SCHEMA` / `VALIDATION_TRACE_SCHEMA`), the MCP server now emits a structured, **metadata-only** stderr event (filter by `event`). The record carries Ajv error metadata (offending-value echoes dropped), submitted key _names_ (capped), counts, and byte size — never raw model output. This gives operators a post-mortem trail for rejections that are otherwise write-free (never reach `failed_steps[]`, never bump `version`). Exposes pure `buildFailedAttemptRecord` / `serializeFailedAttemptLine` helpers from `@sensigo/realm`. Core stays I/O-free; the live `execute_step` response is unchanged.
- **Durable failed-attempt sidecar + `realm run attempts <run-id>` CLI** — the same metadata-only record is also appended to a co-located per-run sidecar (`<runsDir>/<run-id>.attempts.jsonl`) so the failure trail survives stderr. Lock-free single-`O_APPEND` writes (each line ≤ PIPE_BUF), `stat`-based append-and-stop byte ceiling (~256 KB, keeps the first N), and operator-managed retention (co-removed with run files; no GC hook). The `.jsonl` suffix keeps it invisible to `JsonFileStore.list()`. `realm run attempts <id>` prints the records (table, or `--json`) and notes when the sidecar was capped. New `FailedAttemptStore` exported from `@sensigo/realm`. Pure side-channel — never touches the run record / `version` / `failed_steps[]`; best-effort (never throws, never alters the `execute_step` response).

---

## [0.10.1] — 2026-06-26

### Fixed

- **`AirtableAdapter.upsert_record` now uses `PATCH` (was `POST`)** — Airtable's `performUpsert` is only valid on the PATCH records endpoint, so every `update('upsert_record', …)` previously returned HTTP 422 (`"Invalid request: parameter validation failed."`). Body, validation, and response handling are unchanged. Adapter op tests now also assert the HTTP method for every operation, closing the gap that let the wrong verb ship.

---

## [0.10.0] — 2026-06-26

### Added

- **`abandon_run` MCP tool + `realm run abandon <run-id> [--reason …]` CLI** — explicitly abandon a non-terminal run (marks it terminal, phase `abandoned`) via a shared core `abandonRun()` primitive. Idempotent; refuses already-terminal runs (`STATE_RUN_TERMINAL`) and `gate_waiting` runs (`STATE_TRANSITION_DENIED` — resolve the gate via `submit_human_response` first); concurrency-safe (a live writer wins, abandon propagates `STATE_SNAPSHOT_MISMATCH` rather than corrupting). Brings the MCP tool count to 10.
- **`get_run_state` now returns `next_actions` + `next_actions_status`** (`ok` / `auto_pending` / `awaiting_human` / `workflow_unresolved` / `skipped_terminal`) — read-only recovery diagnostics that distinguish a genuinely-parked run from one with no pending agent action.
- **`realm run list --stuck`** — lists advanced-but-parked runs (phase `running` with no claimed step), with idle age.
- **`docs/reference/operating-runs.md`** — "Operating & recovering runs" decision table + recovery loop.

### Changed

- **`deriveRunPhase` honors a new authoritative `abandoned_at` marker** (set by `abandon_run` / `realm run abandon` / `realm run cleanup`): its presence makes `abandoned` the derived phase regardless of `failed_steps` / `terminal_reason`. Fixes a latent case where an idle `running` run carrying `failed_steps` would be mislabeled `failed` on cleanup.
- **`submit_human_response` now rejects a gate response on a terminal run** (`STATE_RUN_TERMINAL`) — defense-in-depth so a late response cannot re-drive a finished run.

---

## [0.9.0] — 2026-06-24

### Changed

- **`$literal` (input_map) now accepts any JSON value — arrays and objects, not just scalars — passed through verbatim** (the literal escape now covers whole subtrees, so a string leaf that looks like a dot-path inside a `$literal` object stays literal). A `$literal` node still must have exactly one key, and a **bare array** as an input_map node value remains rejected (wrap it in `$literal`).
- **Step `config` may now contain nested objects** (previously rejected at load as "nested objects are not supported in v1"). Adapter `config_schema` remains the validator for `uses_service` config; the redundant load-time ban is removed.

---

## [0.8.0] — 2026-06-24

### Changed

- **Defense-in-depth: `executeChain` now no-ops on an already-terminal run.** When invoked for a run whose phase is terminal (`completed`/`failed`/`aborted`/`abandoned`), `executeChain` returns immediately without executing a step or writing the store, instead of attempting to drive it. This is unreachable in normal operation — the eligibility guard added in 0.7.1 already prevents it — and has no observable effect on valid workflows; it hardens the chain boundary so the "terminal runs are never driven" invariant holds at the structural boundary regardless of how a caller reaches `executeChain`.
- **BREAKING — `RunStore.create()` now returns `{ run, created }` instead of `RunRecord`.** `created` is `true` for a freshly written run and `false` when an existing run matched the supplied `idempotencyKey`. In-repo callers and both bundled stores (`JsonFileStore`, `InMemoryStore`) are updated. **External `RunStore` implementations (e.g. the cloud Postgres store) must update their `create()` signature and return the new shape** — destructure `{ run }` at call sites that only need the record.

### Added

- **Idempotency keys are now a first-class, atomically-managed identity.** `JsonFileStore` resolves an `idempotencyKey` through a deterministic per-key pointer index (`<runsDir>/keys/<sha256(workflowId\0key)>.json`) under a per-key lock, instead of an O(n) `readdir` scan with a first-match race. This closes a class of latent issues at the root (TOCTOU double-insert, readdir-order nondeterminism, per-create O(n) cost, silent key↔payload mismatch, and the `save()` import back door) and is crash-safe (run file written before pointer; a pointer to a missing run self-heals; a run written without its pointer is recovered by a lazy legacy-field fallback). Behavior is otherwise equivalent to the previous default: a key match returns the existing run unchanged — nothing is re-driven.
- **`realm run reconcile`** — eagerly builds the key pointer index from existing run records (`--workflow <id>` to scope, `--dry-run` to report without writing). Idempotent and reversible (only creates `keys/`; never mutates run files). Skipping it is safe — the store self-migrates lazily on first touch.
- **Idempotency re-encounter signal.** `ResponseEnvelope` gains an optional `run_phase` (present whenever a run is loaded). `start_run` reports `deduped: boolean`, a state-accurate `context_hint` on a match, and observational warnings when the matched run is still active or was created with different params. `start_run_batch` reports the same per `started[]` item (`deduped`, `run_phase`, `terminal_reason?`, `warnings`). Dedup activity is logged at the tool boundary.
- **Idempotency re-encounter policy.** `start_run` / `start_run_batch` accept two optional, opt-in policy params that default to today's behavior:
  - `on_terminal_match` — when a key matches a **terminal** run: `reuse` _(default)_ / `reject` (throws `STATE_IDEMPOTENCY_KEY_USED`) / `rerun_if_failed` (supersede a `failed`/`aborted`/`abandoned` match with a fresh run; reuse a `completed` one) / `rerun` (always supersede).
  - `on_live_match` — when a key matches a **non-terminal** run: `use_existing` _(default)_ / `fail` (throws `STATE_RUN_ALREADY_ACTIVE`).

  Supersede repoints the key to the fresh run via a single atomic pointer overwrite (the superseded run stays on disk by id, auditable); a lost pointer self-heals to the successor. In `start_run_batch` the policy is batch-level (one policy for all items) and a rejected item is reported in a new `failed[]` array (with its original `index`) rather than aborting the batch. Defaults reproduce prior behavior exactly. `terminate` (abort-then-restart of a live run) is intentionally unsupported — a daemonless file store cannot reliably stop a detached agent.

---

## [0.7.1] — 2026-06-22

### Fixed

- **Terminal runs are no longer re-driven or un-aborted when re-encountered through an idempotency key.** `findEligibleSteps` and `findEligibleGuardSteps` now return no eligible steps for a run in a terminal state, so `start_run` / `start_run_batch` are a clean no-op on an already-processed run (previously a terminal aborted run could be silently re-driven via a permanent idempotency-key match, corrupting it on disk).
- **`deriveRunPhase` now treats `aborted_at` as authoritative.** An aborted run can no longer revert to `running` (or be silently reclassified as `completed`) if a write-path recomputes `terminal_state` while the record still carries `aborted_at`.
- **`realm resume` now actually re-enables a failed run for re-execution.** It resets the run to `running`, re-derives skipped steps, and clears the terminal reason, so the run can be driven with `realm agent --run-id <id>`. Previously it only edited `failed_steps`, leaving the run terminal and un-runnable.

---

## [0.7.0] — 2026-06-21

### Added

- **`realm listen` — general-purpose webhook server.** Routes inbound webhooks to workflows that declare a `trigger:` block: verifies authenticity per `trigger.auth`, optionally filters and deduplicates, creates a run, and spawns a detached `realm agent` for it. Loopback-bound by default (a non-loopback host warns about missing TLS); the request body is capped and timed out before any verification work, and a `--max-concurrent` 503 floor caps in-flight requests. Flags: `--port`, `--host`, `--body-timeout-ms`, `--max-body-bytes`, `--max-concurrent`, `--dedup-store`, `--log-level`. TLS termination, rate limiting, and autoscaling are delegated to a reverse proxy.
- **Workflow `trigger:` block** — a new `workflow.yaml` surface, validated at register time. `type: webhook` with an `auth` mode — `shared_secret` (header token, e.g. Gorgias), `github`, `stripe`, `hmac`, or `none` (verification disabled; trusted-network/localhost only) — plus optional `filter`, `dedup`, and `params_map`. See [YAML Schema Reference → Webhook trigger](docs/reference/yaml-schema.md#webhook-trigger).
- **New exported types** from `@sensigo/realm`: `WebhookTrigger`, `TriggerDefinition`, `WebhookAuth` (and its `AuthSharedSecret` / `AuthGithub` / `AuthStripe` / `AuthHmac` / `AuthNone` members), `FilterCondition`, `TriggerFilter`, `DedupConfig`. New `RunRecord` fields `agent_pid` and `agent_started_at`, set by `realm listen` after spawning an agent.

### Removed

- **`realm webhook` (GitHub-only webhook server) removed.** Its function is replaced by `realm listen` with a workflow `trigger:` block (`auth: { mode: github }` + a `params_map` of the PR fields), proven byte-parity-equivalent to the old hardcoded mapping. `realm webhook` now prints a migration message and exits non-zero. **Migration:** see [`docs/reference/cli-commands.md`](docs/reference/cli-commands.md) (`realm listen`) and [`examples/09-webhook-pr-review/`](examples/09-webhook-pr-review/). The duplicate `checkWebhookSignature` helper was also removed — the shared `verifyGithub` verifier covers it.

---

## [0.6.4] — 2026-06-17

### Changed

- **ShopifyAdapter — GraphQL passthrough** — the previous `fetch('get_order', { store, order_name })` operation performed a fixed query (`ORDERS_BY_NAME_QUERY`), selected specific fields, and returned a normalised `NormalizedOrder` object. Replaced with a single `fetch('query', { store, query, variables? })` operation that accepts any GraphQL query or mutation string and returns the raw GraphQL response body. The caller owns all field selection; the adapter handles authentication, store routing, and error classification only.

### Removed

- **`ShopifyNormalizedOrder` exported type removed** — callers who were typing `result.data as ShopifyNormalizedOrder` should switch to a locally defined type that matches the fields they request in their own query.
- **`get_order` operation removed** — replaced by `fetch('query', { store, query, variables? })`. Callers who were using `get_order` should rewrite the step to pass the `ORDERS_BY_NAME_QUERY` (or any query of their choice) as the `query` param.

### Added

- **Adapter reference documentation** — `docs/reference/adapters.md` now documents all seven shipped adapters. Four new sections added: `GorgiasAdapter` (10 operations), `ParcelPanelAdapter` (2 operations), `ShopifyAdapter` (1 GraphQL passthrough operation), `NotionAdapter` (8 operations). Each section covers constructor config, YAML declaration, per-operation param tables, and an error classification table.

---

## [0.6.3] — 2026-06-16

### Added

- **ParcelPanelAdapter — `fetch('get_tracking_by_id', { store, order_id })`** — look up tracking data by Shopify numeric order ID instead of order number. Same endpoint (`GET /api/v2/tracking/order`), different query param (`?order_id=`). Accepts `order_id` as either `number` or `string`; both formats are normalised to a string before the request is sent.

### Changed

- **ParcelPanelAdapter — `ParcelPanelShipment` and `ParcelPanelOrderBody` interfaces expanded** — now cover the complete ParcelPanel API response shape: `substatus`, `transit_time`, `estimated_delivery_date`, `last_mile`, `products`, `checkpoints`, `customer`, `shipping_address`, `store`, `order_tags`, and more. Both interfaces are now exported from `@sensigo/realm` so callers can type raw API responses directly.

### Fixed

- **ParcelPanelAdapter universal passthrough** — `get_tracking` previously returned a normalised 4-field `NormalizedTracking` object (`tracking_url`, `carrier`, `tracking_number`, `status`), silently discarding the entire API response including all shipments beyond the first, all checkpoint events, customer data, and shipping address. Now returns the complete raw API response as-is.

### Removed

- **`NormalizedTracking` exported interface removed** — callers who were typing `result.data as NormalizedTracking` should switch to `result.data as ParcelPanelOrderBody`, which covers the full response shape.

---

## [0.6.2] — 2026-06-16

### Added

- **GorgiasAdapter — 7 new operations** covering the full ticket and customer resource surface:
  - `fetch('list_tickets', { order_by?, cursor?, limit?, ... })` — GET `/tickets`; returns one page of raw results including `meta.next_cursor` for caller-managed pagination
  - `fetch('get_customer', { customer_id })` — GET `/customers/{id}`; follows Gorgias 301 redirects for merged customers transparently
  - `fetch('list_customers', { order_by?, cursor?, limit?, ... })` — GET `/customers`; same single-page passthrough as `list_tickets`
  - `create('create_ticket', { messages, ...ticketFields })` — POST `/tickets`; full params forwarded as body
  - `create('create_customer', { channels, ...customerFields })` — POST `/customers`; full params forwarded as body
  - `update('update_ticket', { ticket_id, ...ticketFields })` — PUT `/tickets/{id}`; `ticket_id` becomes the path param and is stripped from the body
  - `update('update_customer', { customer_id, ...customerFields })` — PUT `/customers/{id}`; same pattern

  List operations (`list_tickets`, `list_customers`) forward all scalar (`string | number | boolean`) params as URL-encoded query params; non-scalar values (arrays, objects) are silently skipped.

### Changed

- **GorgiasAdapter `get_messages` — `ticket_id` is now optional** — when absent the filter is omitted from the URL, enabling cross-ticket message queries. When present and invalid, `ADAPTER_VALIDATION_FAILED` is still thrown.
- **GorgiasAdapter `get_messages` — `order_by` is omitted when not supplied** — previously defaulted to `created_datetime:asc` regardless of caller intent. Now omitted, letting the Gorgias API apply its own default (`created_datetime:desc`). Callers who need ascending order must pass `order_by: 'created_datetime:asc'` explicitly.
- **GorgiasAdapter `GorgiasMessage` interface** — six previously undeclared fields now documented: `auth_customer_identity`, `integration_id`, `intents`, `rule_id`, `replied_by`, `replied_to`. These were always preserved at runtime via the index signature; the change is documentation only.

### Fixed

- **GorgiasAdapter universal passthrough** — `get_messages` previously cherry-picked fields and computed a derived `body` field from HTML content. All normalisation code (`normalize()`, `NormalizedMessage`, `stripHtmlTags`, `HTML_ENTITIES`) has been removed. Raw Gorgias message objects are now returned as-is, with all 35 API fields intact.
- **GorgiasAdapter `create_message` replaces `post_internal_note`** — the previous `post_internal_note` operation hardcoded `channel: 'note'`, `public: false`, `from_agent: true` regardless of caller input. Replaced with `create_message`, which forwards all caller-supplied fields unchanged.

---

## [0.6.1] — 2026-06-15

### Fixed

- **SSE JSON serialization safety** — MCP tool responses now escape U+0085 (NEXT LINE),
  U+2028 (LINE SEPARATOR), and U+2029 (PARAGRAPH SEPARATOR) as `\uXXXX` sequences in the
  JSON payload. These three characters are the only ones that `JSON.stringify` leaves
  unescaped but Python's `str.splitlines()` treats as line terminators, causing SSE `data:`
  lines to be split mid-JSON and producing `JSONDecodeError` on the client side. Ticket
  content in multilingual workflows (Dutch, Polish, French) that contains these characters
  no longer causes truncated responses. All other non-ASCII characters (accented letters,
  emoji, CJK) pass through unchanged.

---

## [0.6.0] — 2026-06-15

### Added

- `min_retry_seconds` on service `rate_limit` config — enforces a minimum retry-after floor
  for HTTP 429 responses, overriding short `Retry-After` header values.

---

## [0.5.0] — 2026-06-13

### Added

- **`update_record` operation on AirtableAdapter** — PATCH an existing record by `record_id` (`update('update_record', { table, record_id, fields, typecast? })`). Previously the only update path was `upsert_record`, which requires merge fields and can create rows.
- **`delete_records` operation on AirtableAdapter** — batch delete of 1–10 record IDs in a single API call (`delete('delete_records', { table, record_ids })`, Airtable's per-call limit). No internal chunking — more than 10 IDs is a validation error, keeping each step's evidence atomic. The adapter docs recommend `trust: human_confirmed` on delete steps.
- **`sort` support on AirtableAdapter `list_records`** — pass `sort: [{ field, direction? }]` to order results server-side; previously ordering required a pre-built Airtable view.
- **Bounded auto-pagination on AirtableAdapter `list_records`** — opt-in via `fetch_all: true` with two caps, whichever hits first: `max_pages` (default 3, hard cap 10) and `max_bytes` (default 100000 ≈ 25K LLM tokens, hard cap 1000000). On truncation the response carries `truncated: true`, a `truncation_reason` of `page_limit`/`byte_limit`, and the resume `offset`. Unbounded fetch-all is impossible by design.
- **`search_records` operation on AirtableAdapter** — text search across author-named fields, built as an Airtable `FIND`/`OR` formula with the search term escaped (`"` and `\`) to prevent formula injection. `fields` is required: the adapter has no schema discovery by design.
- **AirtableAdapter section in `docs/reference/adapters.md`** — full operation reference (params tables, YAML examples, error mapping), including context-budget guidance for `fetch_all` (~4 bytes ≈ 1 token).

### Changed

- **AirtableAdapter 4xx errors now preserve Airtable's error body** — the API's `error.message` is appended to the thrown message and `error.type` is recorded as `details.airtable_error_type` (previously discarded except on 422). 401 errors add a PAT-format hint when the configured key looks malformed (the key itself is never included). Error codes, categories, and agent actions are unchanged.

---

## [0.4.0] — 2026-06-11

### Added

- **`warn` return type on `StepHandlerResult`** — handlers can now return `{ data, warn: { message: "..." } }` to complete a step normally while recording an advisory warning. The warning is stamped on the evidence snapshot as `EvidenceSnapshot.warn` (never hashed) and surfaced in `ResponseEnvelope.warnings[]`. A warned result is unconditionally final — the retry loop does not retry it. Warnings from intermediate steps in an auto-chain are accumulated per step on `chained_auto_steps[].warnings` and folded into the final envelope's `warnings[]` in chain order.
- **`run.params` in `when:` conditions** — `when:` expressions can now reference run start params via `run.params.<field>` (e.g. `when: "run.params.mode == 'live'"`), alongside the existing `step_id.field` form. Evaluated consistently across step eligibility, guard eligibility, and skip propagation, so a step whose `when:` is statically false for the run's params is skipped cleanly and the run reaches terminal state.
- **Shadow mode convention** — documented in the YAML schema reference: pass `{ mode: "shadow" }` as a run param and annotate side-effect steps with `when: "run.params.mode == 'live'"` to run a workflow in shadow mode without maintaining a duplicate YAML copy.
- **`input_map` on handler steps** — the `uses_service` restriction on `input_map` is lifted; any `execution: auto` step (handler or adapter) can now declare `input_map`. `callHandler` resolves it against run params and prior step evidence (including `$literal` leaves) and passes the result as the handler's `params`. Resolved params are recorded on the evidence snapshot as `resolved_params`, same as adapter steps.
- **`_debug` capture on `execute_step`** — agents can submit a `_debug` field alongside business output to capture reasoning. It is extracted before schema validation and stored on the evidence snapshot as `debug_output` — never validated, never included in `evidence_hash`, never present in `input_summary`, and never forwarded to handlers, service adapters, or the dispatcher.

### Changed

- **Step names `run` and `context` are now reserved** and rejected at workflow registration time — they collide with the `run.params` namespace in `when:` conditions and the `context.resources` namespace in `input_map`. Migration: rename any step using these names (none expected in practice; such steps were never addressable in `when:` path expressions).

---

## [0.3.0] — 2026-06-04

### Added

- **`$literal` sentinel in `input_map`** — workflow YAML authors can now write `{ $literal: <value> }` as a leaf node in `input_map` to inject a static scalar value (string, number, boolean, or null) directly, without any dot-path resolution. Validated at registration time: sibling keys alongside `$literal` and non-scalar values are rejected with a clear error message.
- **Handler graceful abort via `result.abort`** — handlers can now return `{ abort: { message: "..." } }` to cleanly stop a run with `run_phase: 'aborted'` instead of throwing an `Error` (which produces `run_phase: 'failed'`). Mirrors the `execution: guard` abort path. The aborting step is recorded in evidence with `status: 'skipped'`; all downstream steps are skipped; `aborted_at.abort_message` is set on the run record.
- **`uses_resources` on `StepHandler`** — handlers can declare `readonly uses_resources?: readonly string[]` listing the step IDs they read from `context.resources`. When declared, the YAML loader validates at `realm register` time that every listed ID exists in the workflow definition. Missing IDs produce a clear error identifying the step, handler, and the missing resource step ID. Purely informational at runtime — the engine does not filter `context.resources`.

### Changed

- `StepHandlerResult.data` is now optional. Handlers that return only `abort` or `state_update` no longer need to include an empty `data: {}`.
- `RunRecord.aborted_at.conditions` is now optional. Guard aborts continue to populate it; handler aborts set `aborted_at` without a conditions array.

---

## [0.2.0] — 2026-06-03

### Added

- **`execution: guard` step type** — a new step kind that evaluates `abort_unless` conditions against resolved run state. If any condition is not met the run transitions to `run_phase: aborted` and no further steps execute. Guard steps appear in `chained_auto_steps` and always run as auto steps. See the [YAML schema reference](docs/reference/yaml-schema.md) for the full condition syntax.
- `abort_context` on `get_run_state` — when `run_phase` is `aborted`, the response now includes the guard step ID, each evaluated condition with its resolved value, and the optional `abort_message` authored in the workflow YAML.
- **`config_schema`** field on service adapter definitions — a JSON Schema that validates the `config` object passed from a step's `config` field before the adapter is invoked. Invalid configs produce a structured validation error without reaching the adapter.
- `config` pass-through on steps — workflow step definitions now accept an optional `config` object forwarded verbatim to service adapters that declare `config_schema`.
- **`start_run_batch` MCP tool** — atomically enqueues multiple child workflow runs in a single call. All items are validated before any run is created (all-or-nothing semantics). Each item accepts `workflow_id`, `params`, and an optional `idempotency_key` for safe re-runs.
- `parent_run_id` field on `RunRecord` — links child runs to their originating parent run for lineage tracking.
- `idempotency_key` field on `RunRecord` — deduplication key for `start_run` and `start_run_batch` calls. The `JsonFileStore` deduplicates by key within a workflow: a second create with the same key returns the existing run.
- `parent_run_id` and `idempotency_key` optional fields on `start_run` MCP tool.
- `max_fan_out` step field — caps the number of `start_run` / `start_run_batch` calls permitted within a single agent tool-calling loop. Validated at workflow registration (must be a positive integer).
- New error codes `VALIDATION_BATCH_TOO_LARGE` and `VALIDATION_BATCH_ITEMS` in `ErrorCode` union.
- New exported type `InputMapNode` — a recursive union type (`string | { [key: string]: InputMapNode }`) representing a leaf source-path string or a nested map used for nested object construction in `input_map`.
- `input_map` now supports nested object construction. Object nodes assemble a plain nested object by recursively resolving their children as source paths. Maximum depth is 10. Empty object nodes and non-string leaves are rejected at workflow registration time with a clear error message.
- **Agent profile runtime injection** — `agent_profile_instructions` from the MCP protocol step response is now prepended to the LLM system prompt at runtime by the Anthropic and OpenAI providers. Previously the field was present in the protocol but not consumed by the agent loop.

### Changed

- `WorkflowDefinition.input_map` value type changed from `string` to `InputMapNode` (`string | { [key: string]: InputMapNode }`). Runtime behaviour is unchanged for all-string `input_map` blocks.
- `@sensigo/realm-mcp`: individual MCP tool modules are now accessible as subpath exports (`@sensigo/realm-mcp/tools/<name>`).

### Fixed

- MCP server: version assertion now uses a semver pattern regex instead of a hardcoded string, so it no longer needs updating on each release.

### Security

- **ReDoS in `render-template`**: removed `\s*` anchors and excluded `{` from the template variable capture group (`[^}]+?` → `[^{}]+`) to eliminate polynomial backtracking on adversarial inputs containing repeated `{` characters or trailing spaces.
- **CodeQL alerts**: patched Gorgias adapter tag-stripping loop to handle nested-tag bypass patterns (e.g. `<scr<x>ipt>`); replaced sequential entity-escape calls with a single-pass regex to prevent double-unescaping; tightened precondition literal capture group (`(.+)` → `(\S.*)`) to remove leading-whitespace backtracking ambiguity.

### Breaking Changes

- TypeScript API: `StepDefinition.input_map` values are now `InputMapNode` instead of `string`. TypeScript consumers that read values as `string` must narrow: `if (typeof value === 'string') { ... }`.

---

## [0.1.0] — 2026-06-01

### Added

- **Step Trace A1 — contract hardening**: `execute_step` now accepts an optional top-level
  `trace` array of `{ event, timestamp?, data? }` entries alongside `params`. The engine
  canonicalizes submissions in a single pass (deterministic seq assignment, 100-char event cap,
  500-char string-value cap, 20-key data cap, 100-entry / 50 KB hard limits, reserved `trace.`
  prefix drop) and persists the result as `trace`, `trace_digest`, and `trace_summary` on the
  `EvidenceSnapshot`. `evidence_hash` is unaffected — it covers `output_summary` only. Trace is
  silently dropped for non-agent steps. `realm run inspect` shows a compact summary line and a
  yellow warning when the trace was truncated.
  - _Correction 1_: reserved-prefix check now runs on the normalized event (post-trim), so
    whitespace-padded variants like `"  trace.internal"` are correctly dropped. Byte limit now
    uses `Buffer.byteLength(…, 'utf8')` instead of JS string length, giving accurate enforcement
    for multi-byte Unicode payloads. `realm run inspect` truncation warning now reports total
    `discarded_entries` (reserved + overflow) rather than overflow-only.

- `output_schema` field on `StepDefinition` — an optional JSON Schema that
  validates the params an agent submits to `execute_step` before the engine
  claims the step. Symmetric to `input_schema`. Only valid on
  `execution: 'agent'` steps; declaring it on `execution: 'auto'` steps is a
  loader error (`VALIDATION_WORKFLOW_SCHEMA`). Failed validation returns
  `agent_action: 'provide_input'` and leaves the step unclaimed — fully
  re-submittable. Implemented via new `validateOutputSchema` in
  `validation/input-schema.ts` and new error code `VALIDATION_OUTPUT_SCHEMA`.
- `gate.message` template field on gate config — a developer-authored human-facing message resolved at gate-open from step output (and self-reference via `{{ context.resources.MY_GATE_STEP.field }}`). Fail-fast: if any `{{ }}` placeholder cannot be resolved, the engine returns `agent_action: stop` with error code `GATE_MESSAGE_UNRESOLVABLE` and the gate does not open. Resolved message stored as `PendingGate.resolved_message` in the run record and as a dedicated `gate_message` field on `kind: gate_response` evidence snapshots — creating a permanent verbatim record of exactly what the human read at decision time.
- `gate.display` fallback chain (MCP): `gate.message` resolved → `step.prompt` resolved → absent. Present whichever is non-null to the user verbatim.
- `realm run inspect` now renders a `Message:` line under `Choice:` in gate_response evidence entries when `gate_message` is set.
- New error codes: `GATE_MESSAGE_UNRESOLVABLE` (post-resolution `{{ }}` detected in gate.message), `ENGINE_GATE_OPEN_FAILED` (gate-open precondition failed).
- Step templates: `templates:` top-level block and `use_template:` step field. Define
  reusable named step groups with `{{ param }}` placeholders; instantiate them with
  `prefix:` and `params:` at the call site. Resolved at load time — zero runtime overhead.
- `create_workflow` MCP tool — Mode 2 self-directed execution. An agent calls `create_workflow` with a `steps` array and optional `metadata` to register a dynamic workflow and immediately start a run in a single call. Returns a `ResponseEnvelope` with `data.workflow_id` and a populated `next_action` pointing at the first step. The agent then drives the run to completion with `execute_step` exactly as it would for a YAML-registered workflow.
- Dynamic workflow ID derivation — when `metadata.name` is provided, the ID is `<slug>-<6-char-hex-fragment>` (e.g. `jsDoc-audit-a1b2c3`); when omitted, `dynamic-<8-char-hex>`. IDs are deterministic from a UUID fragment and collision-safe in practice.
- Validation on `create_workflow` input: step IDs must be unique, non-empty, and contain no spaces; step descriptions must be non-empty; `timeout_seconds` must be a positive integer if set; `depends_on` entries must reference step IDs that appear earlier in the array; `depends_on` supports at most one predecessor (linear engine). All validation errors are returned in a single `agent_action: 'provide_input'` response.
- Hard error when `agent_profile` is set on any step of a dynamic workflow — the feature requires a registered YAML workflow with a `profiles_dir`. The error message names the step and instructs the agent to use `realm register` with a YAML file instead.
- `list_workflows` hint updated — the response now includes a note directing agents to call `create_workflow` when no registered workflow matches their task.
- `agent_profile` field on `StepDefinition` — associates a named agent persona with an
  `execution: agent` step. The profile content is loaded at register time from a Markdown file
  under the workflow's `profiles_dir` (defaults to `<workflow-dir>/profiles/`). Using `agent_profile`
  on an `execution: auto` step is a hard validation error.
- `profiles_dir` field on `WorkflowDefinition` — optional path (relative to the workflow YAML
  file) pointing to the directory that contains `.md` profile files. Defaults to `profiles/` adjacent
  to the workflow YAML when omitted.
- `resolved_profiles` on `WorkflowDefinition` (runtime-only) — populated by `loadWorkflowFromFile`
  after register-time resolution. Each entry holds `{ content, content_hash }` where `content_hash`
  is the SHA-256 hex digest of the profile file at load time.
- `agent_profile_instructions` field on `ProtocolStep` in the MCP protocol — when a step has a
  resolved profile, the full profile content is included in the workflow protocol so the consuming
  agent loads the persona before executing the step.
- `agent_profile` and `agent_profile_hash` fields on `EvidenceSnapshot` — when a step ran with a
  profile, the snapshot records both the profile name and the SHA-256 content hash for auditability.
- `realm inspect` profile display — when a step's evidence snapshot includes `agent_profile`, the
  step name is followed by a cyan `[profile: <name>]` annotation.
- `code-review` example agent profiles — `profiles/security-reviewer.md` and
  `profiles/quality-reviewer.md` added; `review_security` and `assess_quality` steps reference them
  via `agent_profile`.
- Hard validation error on missing profiles — `realm validate` and `realm register` fail immediately
  with the searched path in the error message when a referenced profile file cannot be found.
- `chained_auto_steps: Array<{ step: string; produced_state: string }>` on `ResponseEnvelope` — when
  `start_run` or `execute_step` chains through one or more `execution: auto` steps, the response
  includes an ordered record of every auto step that ran silently. Omitted when no auto steps were
  chained. Gives consuming agents visibility into engine-driven state advances without agent involvement.
- `hint` field on `list_workflows` response — instructs agents to call `get_workflow_protocol` with a
  `workflow_id` before calling `start_run`.
- Protocol generator: `agent_involvement` for `execution: agent` steps now includes a forward-looking
  note when the step's produced state leads immediately into an `execution: auto` + gate step. The note
  names the downstream step and tells the agent to expect `status: confirm_required` directly in
  response to their `execute_step` call — not `status: ok`. Guards ensure the note is omitted for
  terminal-producing steps and for plain auto steps with no gate trust.
- `call_with` field on `NextAction.instruction` — a ready-to-use flat argument object for calling the
  tool. For agent steps, `call_with.params` is a minimal schema skeleton object derived from
  `input_schema` (e.g. `{ findings: [{ severity: "<critical|high|medium|low>", description: "" }] }`)
  rather than a bare `<YOUR_PARAMS>` string — the agent can navigate and fill it in directly. For human
  gate responses, the placeholder remains a string (e.g. `<approve|reject>`).
- Optional `get_workflow_protocol` call documented as step 0 in the code-review skill — agents that
  prefer upfront schema discovery can call it before `start_run`.
- Optional `location` field added to `assess_quality.findings` items in the code-review example
  workflow (symmetric with the existing `location` field in `review_security`).
- `STEP_ABORTED` error code added to the `ErrorCode` union (after `STEP_TIMEOUT`). Adapters throw
  `STEP_ABORTED` when they observe a cancelled signal; the engine throws `STEP_TIMEOUT` when the
  timeout fires. This separation lets callers distinguish "the transport was cancelled" from "the
  step ran too long".
- `signal?: AbortSignal` as 4th parameter on `StepDispatcher` — the execution engine now passes the
  timeout controller's signal to every dispatcher call. Handler code and inline test lambdas that
  care about cancellation can check `signal?.aborted` at yield points.
- `signal?: AbortSignal` as 4th parameter on `ServiceAdapter.fetch`, `ServiceAdapter.create`, and
  `ServiceAdapter.update` — the signal is forwarded through the adapter chain to the underlying
  transport. JSDoc on the interface documents that implementations are responsible for checking the
  signal at yield points.
- `signal?: AbortSignal` as optional 3rd parameter on `StepHandler.execute()` — allows handler
  implementations to propagate the cancellation signal to nested async operations.
- `withTimeout` refactored — creates an `AbortController` before dispatching, aborts it when the
  timeout fires, and passes `controller.signal` to the dispatcher callback. Previously used
  `Promise.race` without signalling the losing branch; the abandoned branch could hold open
  connection slots and produce duplicate side effects on retried steps.
- `GenericHttpAdapter` now forwards `signal` to `fetch()` and converts native `AbortError` to a
  structured `STEP_ABORTED` `WorkflowError` before the generic error catch, preventing
  mis-classification as `NETWORK_UNREACHABLE`.
- `MockAdapter` abort check — all three methods inspect `signal?.aborted` at entry and throw
  `STEP_ABORTED` immediately if the signal is already aborted, enabling deterministic abort
  testing without real HTTP calls.
- `context_hint` promoted to a required top-level field on `ResponseEnvelope` — every response now
  carries orientation about the current run state and what just happened, including error and blocked
  responses where `next_action` is `null`. Previously only appeared inside `next_action`.
- JSDoc on `ResponseEnvelope.snapshot_id` (audit-only — do not parse) and `ResponseEnvelope.evidence`
  (debugging and CLI inspection only) to reduce agent confusion about opaque fields.
- `GateInfo.display` — the human-facing summary text for a gate (renamed from `GateInfo.prompt`).
- `GateInfo.agent_hint` — optional agent-facing instruction text derived from the gate step's
  `instructions:` field in the workflow YAML. Tells the agent how to present the gate to the user.
- `GateInfo.response_spec` — `{ choices: string[] }` object on every gate response. Replaces the
  removed `params_required` on `NextAction.instruction` as the canonical source for valid choices.
- `orientation` field on `NextAction` — replaces `context_hint` inside `next_action`. Describes
  the current run state and what just happened from the perspective of the next step to take.
  The top-level `ResponseEnvelope.context_hint` field is unchanged.
- `instructions:` field on the `confirm_review` gate step in the code-review example workflow —
  tells the agent how to present the gate display content to the user and how to submit the response.
- `agent_action` field on `ResponseEnvelope` — every `error` and `blocked` response now includes
  `agent_action: AgentAction` (`stop`, `report_to_user`, `provide_input`, `resolve_precondition`,
  `wait_for_human`) so consuming agents can determine recovery strategy without parsing error text.
- `next_action` populated on recoverable error responses — when `agentAction !== 'stop'` and the
  run state is known, the error envelope includes a populated `next_action` pointing the agent to
  the correct next step. Agents no longer need to call `get_workflow_protocol` to recover.
- `next_action` populated on state-guard blocked responses — when the agent calls a step from the
  wrong state, the blocked response now includes `next_action` redirecting to the correct step.
  `blocked_reason.suggestion` indicates either the redirect or that no valid next step exists from
  the current state.
- `transitions` field on `StepDefinition` — declares conditional routing paths from a step.
  Two transition types are supported:
  - `on_error` — for `execution: auto` steps only: when the step's handler throws, the engine
    demotes the error to a `warnings` entry, transitions the run to `transition.produces_state`,
    and continues the chain from `transition.step`. A `status: ok` envelope is returned so the
    agent is not required to take a recovery action on its own — the engine already has.
  - Gate-response keys (`on_reject`, `on_approve`, etc.) — on `trust: human_confirmed` steps:
    when the human submits a choice, the engine looks up `on_<choice>` in `transitions` and, if
    present, routes the run to the branch target instead of the step's normal `produces_state`.
- `branched_via` field on `chained_auto_steps` entries — populated with the transition key
  (e.g. `"on_error"`, `"on_reject"`) for branch hops; omitted on normal progression entries.
- `ResponseEnvelope.status` JSDoc — documents that `status: ok` means "forward progress" (the
  chain advanced and there is a next action), not "the original requested step succeeded". An
  `on_error` branch also returns `status: ok` with the original error demoted to `warnings`.
- Protocol generator: `transitions` field added to `ProtocolStep` — when a step declares
  `transitions`, the briefing includes the full routing map so consuming agents can anticipate
  divergent paths before executing.
- YAML validation at register time for all transition constraints:
  - `on_error` is only permitted on `execution: auto` steps.
  - Non-`on_error` keys must appear in the step's `gate.choices`.
  - Transition target step must exist in the workflow.
  - Transition `produces_state` must be in the target step's `allowed_from_states`.
- `examples/document-intake/` — new end-to-end example demonstrating both branching mechanisms:
  a 5-step intake workflow where `validate_fields` routes back to `extract_fields` on `on_error`
  and `confirm_submission` routes back on `on_reject`.
- `FileSystemAdapter` — new built-in adapter in `@sensigo/realm` that reads a local file and returns
  `{ content, path, line_count, size_bytes }`. Add it to an `ExtensionRegistry` and reference it from
  a step with `uses_service: <name>` and `operation: read`. Validates that the path is non-empty and
  absolute; throws structured `WorkflowError` on ENOENT or read failure.
- `code-review` example upgraded to v2: now accepts `path: string` (absolute file path) instead of
  `code: string`. A `read_code` auto step reads the file via `FileSystemAdapter` with
  `trust: engine_delivered`; the file content is injected into the security and quality review prompts
  via `{{ context.resources.read_code.content }}`. The `assess_quality` step prompt no longer
  re-injects the file content — the agent already has the content from the `read_code` step context.
  Security review step now requires `owasp_category`, `location`, and `remediation` per finding.
  Quality review step adds a required `summary` field.

### Fixed

- MCP `start_run`: `command` in the response is now always `'start_run'`, regardless of whether the
  engine chained an initial `execution: auto` step. Previously the field reflected the internal auto
  step name (e.g. `'read_code'`), causing agents to misinterpret which tool they had called.
- Protocol generator: rewrote misleading agent guidance for `execution: auto, trust: human_confirmed`
  steps — `agent_involvement` previously read `"none — engine executes..."`. It now correctly states
  that the agent will receive `status: confirm_required` and must present `gate.display` / collect a
  choice from `gate.response_spec.choices`. `DEFAULT_RULES` updated to reference `gate.display`
  instead of vague "preview" language.
- `command` in `executeChain` responses now echoes the step name submitted by the caller, not the
  internally chained step name. Previously, chain-wrapped responses reported the wrong `command`,
  which caused agents to misinterpret which step had just completed.
- Terminal `context_hint` (emitted when a run reaches a terminal state) now explicitly directs the
  agent to call `get_run_state` with the run ID to retrieve the full evidence record, instead of
  ending without guidance.
- MCP `start_run`: returns a populated `next_action` when the first step is an agent step (previously
  returned `null`, causing the agent to stall on the very first call).
- MCP `execute_step`: evidence payloads in MCP tool responses are now truncated to avoid injecting
  oversized context into the agent's context window.
- MCP `confirm_required` responses now include a populated `next_action` with the correct
  `submit_human_response` instruction (previously `next_action` was `null`).
- `realm inspect`: step input/output fields are now truncated to 120 characters to prevent
  overwhelming terminal output on evidence-heavy runs.
- MCP tool catch handlers (`start_run`, `execute_step`, `submit_human_response`) now return
  structured JSON on unexpected exceptions instead of a bare `Error: <message>` string. All MCP
  responses are now JSON-parseable on every code path.
- `get_run_state`: error path replaced — was `isError: true` with plain-text `"Error: <message>"`;
  now returns a structured JSON envelope with `status: 'error'`, `agent_action: 'stop'`, and
  `context_hint`. No MCP tool now uses `isError: true`.
- `submit_human_response`: success path now strips `data` and `evidence` (same guard already applied
  by `execute_step`) — gate approval responses are no longer larger than regular step responses.
- `start_run`: all three return paths (no-steps, agent-step-first, auto-chain) now return a full
  `ResponseEnvelope` including `command`, `snapshot_id`, `evidence`, and `warnings`. Previously the
  non-auto paths returned a narrower object missing several envelope fields.
- `slimEvidence` extracted from `execute-step.ts` into a shared MCP utility; that utility has
  since been removed — MCP tools now return `evidence: []` unconditionally. Evidence is available
  via `get_run_state` (count) or `realm inspect` (full data); it is never needed in MCP tool
  responses and was inflating context window usage.
- `snapshot_id` removed from all MCP tool response envelopes — the field was annotated
  "audit-only", was confusing agents that tried to parse it, and is not needed by any tool caller.
- Dead code removed from `execution-loop.ts`: the unreachable `throw err` branch in the
  `validateInputSchema` catch block (which could only be reached if `validateInputSchema` threw a
  non-`WorkflowError` — it does not) has been removed.
- Stale `"Acceptable for Phase 1"` comment removed from `execution-loop.ts` alongside the
  `withTimeout` refactor that resolved the underlying issue.
- `SimpleTransition` and `OnSuccessTransition` types exported from `@sensigo/realm` —
  `SimpleTransition` is the shared `{ step, produces_state }` shape used by `on_error` and
  gate-response transitions; `OnSuccessTransition` is `{ field, routes, default }` for output-field
  routing. `StepDefinition.transitions` is now a named-key + index-signature type rather than a plain
  `Record<string, ...>`, which makes all three transition forms individually typed.
- `on_success` routing on `execution: auto` steps — when a step defines
  `transitions.on_success`, the engine reads the named `field` from the handler's output, looks up
  the string value in `routes`, and falls back to `default` when no key matches. The winning
  `produces_state` is written to the store; the run chain continues from the winning `step`.
  `on_success` is restricted to `execution: auto` steps — using it on an `execution: agent` step
  is a hard validation error at register time.
- YAML loader extended for `on_success` — the reachability pre-pass now adds
  `routes[*].produces_state` and `default.produces_state` to reachable states and skips the
  top-level `produces_state` fallback when `on_success` is present. The uniqueness check applies
  the same exclusion. The transitions validator adds a dedicated `on_success` branch that checks:
  non-empty `field`, at least one `routes` key, a `default` present, all target steps exist in the
  workflow, and each route's `produces_state` is in the target step's `allowed_from_states`.
- `branched_via: 'on_success'` on `chained_auto_steps` entries — when a route is taken, the
  chain accumulator records `branched_via: 'on_success'` alongside the step name and the actual
  persisted `produced_state` (the accumulator push was also moved to after `store.get` so it always
  reflects the committed state, not the definition fallback).
- `ProtocolStep.transitions` type in the MCP protocol generator updated to match the named-key
  `StepDefinition.transitions` shape, importing `SimpleTransition` and `OnSuccessTransition` from
  `@sensigo/realm`.

### Fixed

- Gate response look-up in `submitHumanResponse` — after `StepDefinition.transitions` changed
  from a flat `Record<string, { step; produces_state }>` to a discriminated-key union, the
  expression `stepDef.transitions?.[transitionKey]` no longer had `.produces_state` visible to
  TypeScript. Added a `SimpleTransition` cast that is safe because gate-choice keys (`on_approve`,
  `on_reject`, etc.) can never be `on_success`.
- `Processor`, `ProcessorInput`, `ProcessorOutput` exported from `@sensigo/realm` — these
  interfaces existed in `packages/core/src/extensions/processor.ts` but were not re-exported
  from the package root, making them inaccessible to consumers that build on the processor
  extension point. Fixed as part of correcting a build failure in `@sensigo/realm-testing`
  where `testProcessor` required these types.
- `realm webhook`: Slack env vars (`SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`, `SLACK_CHANNEL_ID`,
  `SLACK_SIGNING_SECRET`, `SLACK_EVENTS_PORT`, `SLACK_WEBHOOK_URL`,
  `SLACK_GATE_REMINDER_INTERVAL_MS`, `SLACK_GATE_ESCALATION_THRESHOLD_MS`) now propagated to
  `runAgent` in the `--run-id` branch. Previously, the branch used by `realm webhook` to
  attach to an existing run called `runAgent` with only `{ existingRunId, definition, params: {} }`,
  leaving `hasTransport` false and preventing the bidirectional Slack gate from ever connecting.
  One-way `notify_*` adapter notifications were unaffected because `SlackAdapter` registration
  in the adapter registry is independent of the transport options.
- `realm agent`: o3/o3-mini/o4-mini misrouted to `OpenAIReasoningProvider` — the `REASONING_MODELS`
  regex `/^o[1-4](-|$)/i` was too broad, sending o3, o3-mini, and o4-mini through the o1-only path.
  These models support the standard Chat Completions API including tool calling. Narrowed to
  `/^o1(-|$)/i`; o3, o3-mini, and o4-mini now route to `OpenAIProvider` and support tool-enabled steps.
- `realm agent`: missing `max_completion_tokens` on o1-series API calls — `OpenAIReasoningProvider`
  omitted the field, leaving the model to use an uncontrolled API default. Now sends
  `max_completion_tokens: 65536` for o1-mini and `32768` for o1/o1-preview.
- `realm agent`: hardcoded `max_tokens: 4096` in `AnthropicProvider` — all three call sites used a
  fixed ceiling insufficient for Claude 3.5 and Claude 4 family models (which support 8192 output
  tokens). Now resolved dynamically: Claude 3.5/Claude 4 → 8192, others → 4096.
- `realm agent`: `callStepWithTools` suppressed `response_format: json_object` when no input schema
  was present — the field was gated on `jsonMode && inputSchema !== undefined`. Schema presence and
  JSON mode are independent concerns; `response_format` now follows `jsonMode` alone, consistent
  with `callStep`.

### Tests

1400 tests across all packages (1020 core, 278 CLI, 55 MCP, 47 testing).
