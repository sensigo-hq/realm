# Project extensions

<!-- description: How a project gives Realm its own adapters, handlers and processors: what each file must export, every refusal, when the code loads, and what a run records. -->

A project gives Realm its own code in files that a workflow names with `extensions`. A file can provide 3 kinds of thing: adapters, handlers and processors. This page gives what a file must export, what each kind must have, every refusal, which commands load the code and when, and what a run records about the code that ran it. Every message shown came from a run of `realm` against a project at `/srv/shop`.

The same 3 kinds can also be built from settings in `realm.yaml`. See [Deployment manifest](deployment-manifest.md).

## Naming the files

```yaml
extensions: ../ext/a.mjs
```

```yaml
extensions:
  - ../ext/a.mjs
  - ../ext/b.mjs
```

`extensions` is one path or a list of paths. Each path is taken from the workflow's folder, and each file must be inside the workflow's project. The field is described in [Workflow file: top-level fields](workflow/top-level-fields.md).

## What a file exports

The file's default export is an object with up to 3 keys. Each is a map from a name to a thing:

```js
export default {
  adapters: { crm: crmAdapter },
  handlers: { order_total: orderTotal },
  processors: {},
};
```

| Key          | Each thing must have                          | Type exported by `@sensigo/realm` | A workflow uses it with              |
| ------------ | --------------------------------------------- | --------------------------------- | ------------------------------------ |
| `adapters`   | The functions `fetch`, `create` and `update`. | `ServiceAdapter`                  | `adapter: <name>` in `services`.     |
| `handlers`   | The function `execute`.                       | `StepHandler`                     | `handler: <name>` on a step.         |
| `processors` | The function `process`.                       | `Processor`                       | Nothing. No workflow field uses one. |

Realm checks that those functions are there, and checks nothing else about the thing. It does not have to be made from a class.

`realm workflow validate` counts what the files gave:

```text
Valid: flow v1 (1 step)
Extensions: ../ext/a.mjs, ../ext/b.mjs (adapters: 0, handlers: 2, processors: 0)
```

### Names

The name of a thing is its key in the map.

| Case                                            | What happens                                                                                                                                                           |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The thing has an `id` that differs from its key | The key is used. `[realm] extension handler registered as 'hello' (map key) but its instance id is 'x' (module '../ext/a.mjs'). The registration name is the map key.` |
| An adapter is named `filesystem`                | It replaces the built-in one. `[realm] extension adapter 'filesystem' from '../ext/a.mjs' overrides the built-in adapter 'filesystem'.`                                |
| Two files give the same name                    | Refused. `Extension handler 'hello' is declared by both '../ext/a.mjs' and '../ext/b.mjs' — extension names must be unique across declared modules.`                   |
| A file and `realm.yaml` give the same name      | Refused. See [Deployment manifest](deployment-manifest.md#refusals).                                                                                                   |

Adapters, handlers and processors are named apart: an adapter and a handler may have the same name.

### File formats

| File                                     | Loaded as                                                        | Recorded as |
| ---------------------------------------- | ---------------------------------------------------------------- | ----------- |
| `.mjs`, or `.js` in an ES-module project | An ES module.                                                    | `esm`       |
| `.cjs`                                   | A CommonJS module. `module.exports` is the object.               | `cjs`       |
| `.ts`, `.mts`, `.cts`                    | TypeScript, through the `jiti` package installed in the project. | `ts-jiti`   |

Without `jiti` in the project, a TypeScript file is refused:

```text
Error loading extensions: Module '../ext/e.ts' (/srv/shop/ext/e.ts) is TypeScript, but 'jiti' is not installed in your project. Install jiti in your project (npm install --save-dev jiti), or compile the module to JS and declare the compiled path.
```

### Refusals

Each message follows `Error loading extensions:`.

| The file                                                    | Message                                                                                                                                                                                                 |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Is not there                                                | `Cannot resolve extension module '../ext/a.mjs' of workflow 'flow' (resolved: /srv/shop/ext/a.mjs): ENOENT: no such file or directory, lstat '/srv/shop/ext/a.mjs'`                                     |
| Is outside the project, or is a link to a file outside it   | `Extension module '../../outside.mjs' resolves to '/srv/outside.mjs', which is OUTSIDE the workflow's trust root '/srv/shop'. Extension modules must live within the project containing the workflow …` |
| Throws when it is loaded                                    | `Failed to import module '../ext/a.mjs' (/srv/shop/ext/a.mjs): DATABASE_URL is not set`                                                                                                                 |
| Has a syntax error                                          | `Failed to import module '../ext/a.mjs' (/srv/shop/ext/a.mjs): Unexpected end of input`                                                                                                                 |
| Imports a package that is not installed                     | `Failed to import module '../ext/a.mjs' (/srv/shop/ext/a.mjs): Cannot find package 'not-installed-pkg' imported from /srv/shop/ext/a.mjs`                                                               |
| Has no default export                                       | `Extension module '../ext/a.mjs' has no default export — export a declarative object: export default { adapters: { name: instance }, handlers: { ... }, processors: { ... } }`                          |
| Exports a list or a function                                | `Extension module '../ext/a.mjs': default export must be a plain object ({ adapters?, handlers?, processors? }), got array.`                                                                            |
| Exports an object with `register` or `getAdapter` functions | `Extension module '../ext/a.mjs': default export looks like an ExtensionRegistry instance. Export a declarative object instead: …`                                                                      |
| Has a key other than the 3                                  | `Extension module '../ext/a.mjs': unknown key 'helpers' in default export — allowed keys are 'adapters', 'handlers', 'processors'.`                                                                     |
| Has a list where a map belongs                              | `Extension module '../ext/a.mjs': 'handlers' must be an object map of name → instance, got array.`                                                                                                      |
| Has an entry that is not an object                          | `Extension handler 'hello' in '../ext/a.mjs': expected an object instance, got null.`                                                                                                                   |
| Has a handler without `execute`                             | `Extension handler 'hello' in '../ext/a.mjs': missing callable 'execute' — handlers must implement 'execute' per the @sensigo/realm StepHandler interface.`                                             |
| Has an adapter without one of its 3 functions               | `Extension adapter 'crm' in '../ext/a.mjs': missing callable 'create' — adapters must implement 'fetch'/'create'/'update' per the @sensigo/realm ServiceAdapter interface.`                             |
| Has a processor without `process`                           | `Extension processor 'clean' in '../ext/a.mjs': missing callable 'process' — processors must implement 'process' per the @sensigo/realm Processor interface.`                                           |

A value of `extensions` that is not a path or a list of paths is refused by the workflow loader:

```text
Invalid workflow: 'extensions' must be a non-empty module path or a non-empty array of module paths (e.g. extensions: ./dist/registry.js)
```

## Handlers

See [Handlers](handlers.md).

## Adapters

```ts
interface ServiceAdapter {
  readonly id: string;
  readonly config_schema?: Record<string, unknown>;
  readonly defaultRetryAfterSeconds?: number;
  fetch(operation, params, config, signal?): Promise<ServiceResponse>;
  create(operation, params, config, signal?): Promise<ServiceResponse>;
  update(operation, params, config, signal?): Promise<ServiceResponse>;
  delete?(operation, params, config, signal?): Promise<ServiceResponse>;
}

interface ServiceResponse {
  status: number;
  data: unknown;
}
```

A step chooses the function with `service_method`: `fetch`, `create`, `update` or `delete`. Without it, `fetch` is called.

### What a function receives

| Argument    | Holds                                                                               |
| ----------- | ----------------------------------------------------------------------------------- |
| `operation` | The step's `operation`. The step's name if it has none.                             |
| `params`    | The values the step's `input_map` resolved to. `{}` without one.                    |
| `config`    | `adapter` and `trust` from the service, then the keys of the step's `config` block. |
| `signal`    | An `AbortSignal` that fires when the step's time limit passes.                      |

This step:

```yaml
only:
  description: Call the adapter.
  execution: auto
  uses_service: crm
  operation: get_customer
  config: { region: eu }
  input_map:
    id: run.params.id
```

in a run started with `{"id":"C-9"}`, called `fetch` with:

```json
{
  "operation": "get_customer",
  "params": { "id": "C-9" },
  "config": { "adapter": "crm", "trust": "engine_delivered", "region": "eu" }
}
```

### What a function returns

| The function                                        | The step                                                                            |
| --------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Returns `{ status, data }` with an object as `data` | Completes. Its output is `data`.                                                    |
| Returns `{ status: 200, data: 42 }`                 | Completes. Its output is `{"data":42,"status":200}`.                                |
| Throws an `Error`                                   | Fails: `Step 'only' failed: Adapter 'crm' threw: the CRM is down`                   |
| Throws a `WorkflowError`                            | Fails with that error. See [Handlers](handlers.md#what-a-thrown-error-does).        |
| Is `delete`, and the adapter has none               | Fails: `Step 'only' failed: Adapter 'crm' does not support service_method 'delete'` |

Realm does not read `status`. An adapter reports a failure by throwing.

### `config_schema`

A step may have a `config` block only if its adapter has a `config_schema`, a JSON Schema for that block. `realm workflow validate` and `realm workflow register` check the block against it:

| The step                                               | Message                                                                                                                                               |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Has a `config` the schema refuses                      | `Invalid workflow: Step 'only': config validation failed against adapter config_schema: must be equal to one of the allowed values (step at line 10)` |
| Has a `config`, and the adapter has no `config_schema` | `Invalid workflow: Step 'only': 'config' declared but adapter 'plain' does not declare 'config_schema' (step at line 10)`                             |

`realm agent --workflow` does not make this check. It ran both workflows above, and the adapter received the refused `config`.

## When each command loads the code

| Command                                                                                  | Loads the code                                    | If loading fails         |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------ |
| `realm workflow validate`, `register`, `watch`                                           | Before it accepts the workflow.                   | The workflow is refused. |
| `realm workflow test`                                                                    | Before the fixtures run.                          | The command fails.       |
| `realm agent --workflow`, `realm workflow run`                                           | Before the run is created.                        | No run is created.       |
| `realm agent --run-id`                                                                   | Before it continues the run.                      | See below.               |
| `realm listen`                                                                           | When it starts, for every workflow it mounts.     | It does not start.       |
| `realm mcp`, `realm serve`                                                               | The first time a tool call needs the workflow.    | The tool call fails.     |
| `realm run respond`, `realm run drain`, `realm run advance` (added after version 0.46.0) | When it runs.                                     | The command fails.       |
| `realm-mcp`, from the package `@sensigo/realm-mcp`                                       | Never. A step that needs project code is blocked. |                          |
| `realm run list`, `inspect`, `attempts`, `diff`, `replay`, `export`                      | Never.                                            |                          |

With a code file that throws when loaded, `realm run inspect`, `list`, `replay` and `diff` gave their usual output.

`realm listen` loads again in each `realm agent` it starts. `realm mcp` and `realm serve` load a project's code once: when it has changed since, a run that has its own copy of other code runs that copy in a process of its own, so neither needs a restart after a code file changes (added after version 0.51.0). For a run that has no copy, or that follows the newest version, they keep the code they loaded: restart them.

### Which code a run runs

Added after version 0.51.0. When a run starts, Realm keeps a copy of the project's code as it is at that moment, under [`code/`](environment-and-files.md) in its home folder, and the run's later steps run from that copy. You can save `pay.ts` while refunds are waiting for the manager: those refunds are paid by the code they began with, and new ones by the new code. `realm run move <run-id> --force` brings a run today's code, together with the newest version of its workflow; [`realm run inspect`](cli/realm-run-reading.md#code) says which code a run has.

| The run                                                                                                           | Runs                                                                                           |
| ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Was started by this version, in a project with code                                                               | The code it was started with, or was last moved to.                                            |
| Is of a workflow with [`open_runs: follow`](workflow/top-level-fields.md#open_runs)                               | The code in the folder on the day each step runs.                                              |
| Was started by 0.51.0 or earlier; or its code is over the limit of 50,000 files or 500 MB, or could not be copied | The code in the folder on the day each step runs.                                              |
| Is continued with `--extensions-module`                                                                           | That module in place of the files that the workflow names, and the folder's code for the rest. |

The copy holds the code files in the project's folder, the files and packages they import, and the lines of `realm.yaml` that say which function a step runs. Not kept, so today's is used:

- **what the code reads by itself:** a letter, a prompt, a `.env`, the settings in `realm.yaml`;
- **a code file outside the project's folder whose name is only known while the code runs,** such as `import(name)`; [`realm workflow register`](cli/realm-workflow.md#register) names the line;
- **a program that a step starts,** such as a Python script ([list it](workflow/services-profiles-and-context.md#programs-on-your-machine), and Realm says when a program of the machine has changed). Started as `node`, it is today's Node; started as `process.execPath`, the one the run began with;
- **Realm's own packages.**

To keep a script or a file with the run, list it under `workflow_context` and hand the step its place: see [Run the script, and send the file, that the run began with](workflow/services-profiles-and-context.md#run-the-script-and-send-the-file-that-the-run-began-with), and [A Python script and its packages](workflow/services-profiles-and-context.md#a-python-script-and-its-packages). `realm run move` then brings today's only when you name it, with [`--take`](cli/realm-run-acting.md#move).

What works differently for a run that goes on in its older code, in a process of its own:

- `opendir`, `stat` and a program such as `ls` see today's folder. Code that finds its own files with them stops when one was added or renamed since, instead of running it.
- A package that looks for the project from its own place, such as `app-root-path`, finds the copy.
- A code file that a run writes into the project can't be loaded by a later command of that run. The step is refused, and the message gives the ways out.
- What a module keeps in its memory, a rate limit included, is kept once for each version of the code, and for each Node it runs on.
- An app that stayed open, in a project of ES modules, may need a new start after such a refusal, also when the file that caused it is gone.

**Its Node.** An installed package can have a part that was built for one major version of Node, such as a database driver. So Realm keeps the Node that a run began with too, under [`node/`](environment-and-files.md), and the run's record names its major version. When Realm runs on another one later, because you installed Node 24 or because your AI app has a Node of its own, the run's code still runs on Node 22, also when the code is the same. A newer 22.x that starts a run takes the place of the older one, so open runs get its security fixes. `realm run move` brings a run the Node that the command runs on, together with today's code.

The first start with a new Node waits until its copy is made: about a tenth of a second, and up to some seconds from a slow disk. When the kept Node is gone, the run is refused and nothing of it runs:

```text
This run began on Node 22, and Realm runs on Node 24 here. The Node 22 that Realm kept for it is no longer in Realm's folder. Nothing was run and nothing was recorded. To go on, start Realm with Node 22, or go on with today's: realm run move <run-id>.
```

The Node that Debian and Ubuntu install with `apt` can't be kept, because it reads a part of itself from `/usr/share` each time it starts. Runs started with it use the Node of the day, and [`realm workflow register`](cli/realm-workflow.md#register) says so. Node from [nodejs.org](https://nodejs.org), from `nvm` and from Homebrew can be kept.

### `realm agent --run-id` and code that does not load

| The run                   | After the failed command                                                |
| ------------------------- | ----------------------------------------------------------------------- |
| Has run no step yet       | It is ended as `failed`, with the cause `extensions_load_failed`.       |
| Has run at least one step | It is as it was. A run waiting at a gate was still waiting at the gate. |

```text
Error: Failed to import module '../ext/a.mjs' (/srv/shop/ext/a.mjs): boom at import
```

```text
Phase: failed
Sealed by: extensions_load_failure
Cause: extensions_load_failed
```

After the file was fixed, the same `realm agent --run-id` command opened the run again and ran it.

### `--extensions-module <path>`

`realm agent`, `realm workflow run`, `realm workflow validate`, `realm workflow test`, `realm mcp`, `realm serve`, `realm run respond`, `realm run drain` and `realm run advance` (added after version 0.46.0) take `--extensions-module <path>`. The file is loaded in place of every file the workflow names. It does not have to be inside the project.

```text
[realm] --extensions-module override active: loading '/srv/repair.mjs' (resolved: /srv/repair.mjs). Declared workflow extensions are IGNORED.
```

The flag does not replace `realm.yaml`.

## What a run records

When a step runs, Realm records which code the process had loaded. `realm run inspect` prints it:

```text
Extension Identity (1 entry):
  1. captured 2026-10-02T00:21:08.513Z (pid 3318070)
     module: ../ext/a.mjs -> /srv/shop/ext/a.mjs (esm)
             entry_hash 35391d53865df6a1acba50fbda535cd9de562acbc927ce3d10340fbdc0ab4c9a
     tree: 5 files, 637 bytes
           tree_hash a2b2f92cfc3d679cfeae27ac52d4343972aaaed81ab143d6dbff914c50d706f1
     signals: package_version 1.4.0
     lockfile: package-lock.json (sha256 over these files: 829145c35459e9c807d45145dedb2fe0b40b1a4ea10e8c11da2bae9f94eba090)
     coverage (dir_tree_v1): covers files under /srv/shop/ext matching dir_tree_v1: include .js,.mjs,.cjs,.ts,.mts,.cts,.json; exclude dirs node_modules,.git; skip symlinks; sort by relpath; sha256(relpath\0filehash); caps 2000 files/50MB; imports outside these roots, node_modules, and runtime dynamic imports are NOT covered.
```

| Part         | Holds                                                                                                                                                                                                                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `captured`   | When this process loaded the code, or last rebuilt its list of handlers because `realm.yaml` or a `dotenv` file named from its folder changed, and the ID of the process.                                                                                                                        |
| `[override]` | Printed after the process ID if `--extensions-module` was used.                                                                                                                                                                                                                                  |
| `module`     | For each file: the path as written, the path it resolved to, the format, and a SHA-256 hash of the file.                                                                                                                                                                                         |
| `tree`       | One hash over the code files in the folders that hold the named files, with the number of files and their size.                                                                                                                                                                                  |
| `signals`    | The `version` in the project's `package.json`, and the commit that `.git/HEAD` points to. Recorded, and not compared.                                                                                                                                                                            |
| `lockfile`   | The project's lockfile: the files' paths from the project's folder and a SHA-256 over their paths and hashes, or that none was found, or that it cannot be read (an unreadable lockfile is compared by its file names only). Compared like the code. A run made after version 0.50.0 records it. |
| `coverage`   | Which files the tree hash covers.                                                                                                                                                                                                                                                                |

The tree hash covers files ending in `.js`, `.mjs`, `.cjs`, `.ts`, `.mts`, `.cts` or `.json`, at any depth under the folder of each named file. It leaves out `node_modules`, `.git` and links. It stops at 2000 files or 50 MB. A file that the code imports from another folder is not covered.

The lockfile is every one of `npm-shrinkwrap.json`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock` and `bun.lockb` in the nearest folder that holds one, looking first in the project's folder and then in each folder above it, up to the repository's root (the first folder with a `.git` directory). Outside a repository it never looks in the user's home folder or above it, unless the project's folder is the home folder itself; then it looks there and no higher. When `npm-shrinkwrap.json` is present, `package-lock.json` beside it is left out, as npm itself ignores it. It records what the project declares, not what `node_modules` holds.

A process takes each file's hash at one of two moments: a module's own file just before that module first loads; any other file when a sweep of its folder first finds it, just before a module of that folder first loads. It reads each lockfile once, just before it first loads the code of a project that uses it (for a project with no code of its own, when it first loads `realm.yaml`), and keeps it for every project that uses it, even when an import fails, so a package installed afterwards without a restart shows as a changed lockfile. It keeps each file's hash, so a process that keeps running after a file changes records the file as it loaded it, with three exceptions:

- A file first loaded later, through a module that loads later, keeps its first hash.
- A file that another module had already loaded records its edit when it is first named as a module itself.
- When a module's import fails, its folder is read again when it is retried, so the record names the fixed files, and also any file of that folder that had already loaded and was edited in between, though the process keeps running the copy it loaded.

When `realm.yaml`, or a `dotenv` file named from its folder (the default `.env` included), changes, the process rebuilds its list of handlers at the next run but does not load the code again: `captured` is then the time of the rebuild, while every hash already taken stays as it was.

For a project with a `realm.yaml`, the record also holds that file's path and hash, and the names of the secrets it refers to. See [Deployment manifest](deployment-manifest.md#what-a-run-records).

### When the code changes during a run

A run that [keeps its code](#which-code-a-run-runs) goes on with that code when a file changes, and the warning below is not printed. The rest of this section is about a run without a copy.

Realm adds an entry when a step runs and the loaded code differs from the last entry. A changed lockfile counts as changed code. When an answer is given over MCP with its `claim_token`, Realm runs the steps after it in the same call only when the server's code, lockfile included, is the code the run last ran with. Otherwise the reply's `next_actions` holds `advance_run`, and the owed steps run with the code of whichever program advances the run. A run whose last entry was recorded by version 0.50.0 or earlier does not compare lockfiles until its code changes. A run was paused at a gate, a code file was edited, and a new `realm agent --run-id` continued the run:

```text
[realm] WARN: extension code identity differs from this run's last recorded identity — recorded tree_hash a2b2f92c… (captured 2026-10-02T00:21:08.513Z), current tree_hash b71e8739… (captured 2026-10-02T00:21:25.606Z). Advisory only — the run proceeds; …
```

```text
Extension Identity (2 entries):
  1. captured 2026-10-02T00:21:08.513Z (pid 3318070)
     …
  2. captured 2026-10-02T00:21:25.606Z (pid 3333013)
     …
```

The run goes on. The warning does not stop it.

### `--check-drift`

`realm run inspect <run-id> --check-drift` hashes the files on disk again and compares them with the last entry:

```text
Drift check (pure recompute of the last execution entry under its recorded rules):
  module /srv/shop/ext/a.mjs: same
  tree: same
  lockfile: same
```

A file that differs is shown with both hashes:

```text
  module /srv/shop/handlers.mjs: DIFFERS (recorded 1bce8906e68a…, current 7c022774ac3b…)
```

The check compares files on disk with what the run recorded. A running `realm mcp` or `realm serve` may still hold older code than the disk.

For steps that ran from [the run's own copy of the code](#which-code-a-run-runs), only the files are compared (added after version 0.51.0):

```text
Drift check (pure recompute of the last execution entry under its recorded rules):
  module /srv/shop/pay.ts: DIFFERS (recorded ccacabd0db3a…, current f7bc164b04f4…)
  manifest /srv/shop/realm.yaml: same
  tree: not compared (this run goes by its own copy of the code)
  lockfile: not compared (this run goes by its own copy of the code)
```

## Workflows made by an assistant

A workflow made with the `create_workflow` tool has agent steps only, and the tool takes no `extensions`. Realm also refuses to load code for a stored workflow that is marked as made by an assistant and has `extensions`.

## Which realm your code imports

npm can install a realm package more than once on one machine: once in your project, and once more with the `realm` command, or nested under another realm package. Your code imports the copy nearest its own file. The `realm` command imports the copy installed with it. This page calls each of them a copy.

Your code and the `realm` command must use the same realm version. Copies of one version work together: an error or a provider made with one copy is recognised by the other. Copies of different versions do not, even one patch apart. The same holds for a program of your own that uses the realm packages as a library.

Copies of one version working together was added in 0.46.0. On 0.45.0 two copies do not recognise each other's objects, whatever their versions, so matching version numbers are not enough there: your code and the command must share one copy. Install `@sensigo/realm-cli` in the project beside `@sensigo/realm`, at the same version, and run it with `npx realm`.

With different versions, Realm objects do not cross versions: a `WorkflowError` your handlers or adapters throw is not recognised — its step fails after one attempt, without that error's own code and retry setting. From a copy that carries the release mark, the message names both versions and both folders, and the reply of the call that ran the step (`start_run` or `execute_step` over MCP) carries the code `ENGINE_RELEASE_LINE_MISMATCH`. From an older copy with no mark (0.45.0 and earlier), the step fails with the ordinary failure message plus a note — the class carries no release mark, what was not used if it is realm's, and the way out — and the reply carries `ENGINE_HANDLER_FAILED` (`ENGINE_ADAPTER_FAILED` for an adapter); [Upgrade Realm](../guides/upgrade.md) shows one. Either way the run record keeps the message only. A handler of the project's 0.46.1 copy under a `realm agent` of 0.46.0 fails its step like this (the project's copy is 0.46.0 given the version number 0.46.1 for this example; folders shortened):

```text
✗ Step 'only' failed: Handler 'flaky' threw a WorkflowError from realm 0.46.1 (/srv/shop/node_modules/@sensigo/realm); this engine runs realm 0.46.0 (/usr/lib/node_modules/@sensigo/realm-cli/node_modules/@sensigo/realm). Realm objects do not cross versions, so its code 'SERVICE_RATE_LIMITED' and its retry setting were not used. Install @sensigo/realm@0.46.0 (and every other @sensigo package the project has, at 0.46.0) in the project your code imports it from, or, when you run the realm command, run version 0.46.1 there: 'npm install --save-dev @sensigo/realm-cli@0.46.1', then 'npx realm'.
```

Where your code is loaded, the command warns about it first, as [`REALM_RELEASE_LINE_MISMATCH`](workflow/loader-diagnostics.md#warning-codes):

```text
⚠ Your project's @sensigo/realm is 0.46.1 (/srv/shop/node_modules/@sensigo/realm, installed by the project); this realm command runs @sensigo/realm 0.46.0. Realm objects do not cross versions: a WorkflowError your handlers or adapters throw is not recognised — its step fails after one attempt, without that error's own code and retry setting. Install @sensigo/realm@0.46.0 (and every other @sensigo package the project has, at 0.46.0) in the project your code imports it from, or, when you run the realm command, run version 0.46.1 there: 'npm install --save-dev @sensigo/realm-cli@0.46.1', then 'npx realm'.
```

A provider module given to `realm agent --provider-module` whose `LlmProvider` comes from another realm-cli version is refused with `Error: the provider module's LlmProvider comes from @sensigo/realm-cli <its version> (<its folder>); this realm command is @sensigo/realm-cli <the command's version> (<its folder>). …` and exit code 1. The message ends with the two ways out: run the project's own realm at its version (`npm install --save-dev @sensigo/realm-cli@<its version>`, then `npx realm`), or install `@sensigo/realm-cli` and `@sensigo/realm` at the command's version in the project — installing only the matching `@sensigo/realm-cli` would let the provider through and fail at the first handler error instead. These messages were added in 0.46.0; on 0.45.0 the step fails as `ENGINE_HANDLER_FAILED` and the provider is refused with `Error: provider module default export must be an instance extending LlmProvider.`

To see the versions, run `realm --version`, and in the project `npm ls @sensigo/realm @sensigo/realm-cli`. Every number must be the same. To fix a difference, install every realm package the project uses, and the `realm` command, at one exact version (see [Upgrade Realm](../guides/upgrade.md#2-upgrade-every-package-together)). Or install `@sensigo/realm-cli` in the project at the same version as the project's `@sensigo/realm`, and run it with `npx realm`.

A package of handlers or adapters that other projects install should declare `@sensigo/realm` in `peerDependencies` with a caret range on the version it was built against (for example `"^0.46.0"`), and also in `devDependencies`, so that its own tests have a copy. When the project's version is inside the range, the package uses the project's copy. When it is outside, npm with its default settings refuses the install with `ERESOLVE`. A package that declares `@sensigo/realm` as an ordinary dependency at a version other than the project's brings a second copy, and Realm does not recognise that copy's errors.

### A store of your own

A program that hands Realm a store of its own (a run store, a workflow store, a trace buffer or a failed-attempt store) must declare which realm it belongs to, once, from the `@sensigo/realm` the store imports its errors from:

```js
import { declareReleaseLine } from '@sensigo/realm';

class TenantScopedRunStore {
  /* … */
}
declareReleaseLine(TenantScopedRunStore);
```

A store built as a plain object is declared with `declareReleaseLine(store)`. Realm's own store classes already carry their line. A store that declares none is refused with `ENGINE_RELEASE_LINE_UNDECLARED`; a store from another realm version with `ENGINE_RELEASE_LINE_MISMATCH` — by `createRealmMcpServer`, every published tool handler, the exported engine functions that take a store, and the two trace-buffer constructors that take a run reader, before any work. A program that builds the MCP server inside an `http` request handler must catch the refusal: a handler that throws ends the process. This was added in 0.46.0.

## See also

- [Write a step handler](../guides/step-handlers.md)
- [Handlers](handlers.md), [Adapters](adapters.md), [Deployment manifest](deployment-manifest.md)
- [Deploy a project](../guides/deploy.md)
- [`realm run`: commands that read](cli/realm-run-reading.md) covers `inspect --check-drift`.
