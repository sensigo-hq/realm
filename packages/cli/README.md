# @sensigo/realm-cli

Run autonomous agent workflows, host an MCP server over HTTP, and manage workflow definitions and run history from the terminal.

## Installation

```
npm install -g @sensigo/realm-cli
```

## Commands

### realm workflow \<command\>

| Command    | Description                                           |
| ---------- | ----------------------------------------------------- |
| `init`     | Scaffold a new workflow directory                     |
| `validate` | Validate a workflow YAML file                         |
| `register` | Register a workflow from a directory                  |
| `watch`    | Watch a workflow directory and re-register on changes |
| `run`      | Start a workflow run                                  |
| `test`     | Run workflow tests                                    |

### realm run \<command\>

| Command   | Description                                                                                                                                                         |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list`    | List all runs                                                                                                                                                       |
| `inspect` | Inspect a run's steps and evidence                                                                                                                                  |
| `replay`  | Replay a completed run                                                                                                                                              |
| `diff`    | Diff two run records                                                                                                                                                |
| `resume`  | Resume a paused run                                                                                                                                                 |
| `respond` | Submit a response to a human gate                                                                                                                                   |
| `advance` | Run what a run owes the engine — an expired question's declared on_expiry, then its guards and automatic steps — from this shell, with no model provider and no key |
| `cleanup` | Delete old or terminal runs                                                                                                                                         |

### Top-level commands

| Command | Description                                |
| ------- | ------------------------------------------ |
| `mcp`   | Start the MCP server over stdio            |
| `serve` | Start the HTTP gateway                     |
| `agent` | Run a workflow step using a built-in agent |

## Using `realm agent`

| Flag                | Description                                                                                                                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--workflow <path>` | Path to workflow directory or `workflow.yaml` file                                                                                                                                                                                                                  |
| `--provider <name>` | LLM provider: `openai` or `anthropic` (chosen from the API key that is set; OpenAI when both are). Another word is refused, and so is a provider whose API key is not set                                                                                           |
| `--model <name>`    | The model, as the provider names it, for every agent step that names none. Needed when an agent step names none and the workflow has no `defaults.model`: realm has no default model (not given with `--provider-module`). `realm listen` takes it by the same rule |
| `--base-url <url>`  | Base URL for OpenAI-compatible endpoints                                                                                                                                                                                                                            |
| `--run-id <id>`     | Attach to an existing run                                                                                                                                                                                                                                           |
| `--params <json>`   | Initial run parameters as JSON                                                                                                                                                                                                                                      |
| `--register`        | Store the workflow definition in the Realm home's store, as `realm workflow register` does                                                                                                                                                                          |

**DeepSeek / Qwen / other OpenAI-compatible providers:**

```bash
OPENAI_API_KEY=<your-key> realm agent \
  --workflow ./my-workflow \
  --provider openai \
  --base-url https://api.deepseek.com \
  --model deepseek-chat
```

## Custom Providers

`realm agent` supports custom LLM providers via `--provider-module`. Pass the path to an ESM
module that exports an instance of `LlmProvider` or `ToolCapableLlmProvider` as its default
export.

**Minimal example:**

```javascript
// my-ollama-provider.mjs
import { LlmProvider } from '@sensigo/realm-cli/agent';

class OllamaProvider extends LlmProvider {
  async callStep(prompt) {
    // ask your local Ollama for a JSON answer to the step's prompt
    const response = await fetch('http://localhost:11434/api/generate', {
      method: 'POST',
      body: JSON.stringify({ model: 'llama3.2', prompt, format: 'json', stream: false }),
    });
    const reply = await response.json();
    return JSON.parse(reply.response);
  }
}

export default new OllamaProvider();
```

```bash
realm agent --workflow ./my-workflow --provider-module ./my-ollama-provider.mjs
```

The module must export an **instance** (not a class) as its default export. The instance must
extend `LlmProvider` (for basic steps) or `ToolCapableLlmProvider` (for tool-enabled steps),
both exported from `@sensigo/realm-cli/agent`.

When the workflow names a model for a step, `callStep` is given it as `opts.model`, its fourth
parameter. Return `stepModel: true` from `capabilities()` when you use it; a module that doesn't is
refused when the steps ask for different models. How hard a step asks its model to think comes as
`opts.effort`: return `stepEffort: true` when you use it.

Custom provider modules are user-supplied code executed in the same process as `realm agent`.
Only use modules you trust.

`--provider-module` cannot be combined with `--provider`, `--model`, `--base-url`, `--strict-base-url`, `--prompt-cache` or `--cache-diagnostics on`.

## Programmatic extension

The `@sensigo/realm-cli` package exports its command groups for embedding in custom CLI applications. Import `workflowCommands`, `runCommands`, and `topLevelCommands` (arrays of `Command` objects from `commander`) and register them into your own CLI program.

## Full documentation

Full documentation: https://github.com/sensigo-hq/realm
