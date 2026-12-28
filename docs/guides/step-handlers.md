# Write a step handler

<!-- description: Write a handler, a function from your project that an auto step runs: read its input and settings, then return a result, fail, or stop the run. -->

A handler is a function from your project that an `auto` step runs. Use one when a step needs logic that no built-in adapter covers: a calculation, a check, a call to your own code. At the end of this guide you have a handler that reads its input and its settings, and you know the three ways it can end: return a result, fail, or stop the run.

## Before you start

You need a workflow you can run. [Write your first workflow](first-workflow.md) makes one.

## 1. Write the handler

Create `registry.mjs` beside `workflow.yaml`. The file's default export has a `handlers` map. Each handler has an `id` and an `execute` function:

```javascript
export default {
  handlers: {
    order_total: {
      id: 'order_total',
      async execute(inputs, context) {
        const quantity = inputs.params.quantity;
        const unitPrice = context.config.unit_price;
        if (typeof quantity !== 'number' || quantity <= 0) {
          throw new Error(`quantity must be a positive number, got ${JSON.stringify(quantity)}`);
        }
        if (quantity > 1000) {
          return { abort: { message: 'Orders over 1000 units are quoted by hand.' } };
        }
        return { data: { total: quantity * unitPrice } };
      },
    },
  },
};
```

`execute` receives two things:

| Argument             | Holds                                              |
| -------------------- | -------------------------------------------------- |
| `inputs.params`      | The step's input, built by the step's `input_map`. |
| `context.config`     | The step's `config` block from the workflow file.  |
| `context.run_params` | The parameters the run was started with.           |
| `context.resources`  | The outputs of earlier steps, by step name.        |
| `context.run_id`     | The ID of the run.                                 |

## 2. Point the workflow at it

Name the file with `extensions` at the top of the workflow, and name the handler on the step:

```yaml
id: price
name: Price an order
version: 1
extensions: ./registry.mjs

params_schema:
  type: object
  additionalProperties: false
  required: [quantity]
  properties:
    quantity:
      type: number

steps:
  total:
    description: Work out the order total.
    execution: auto
    handler: order_total
    config:
      unit_price: 12.5
    input_map:
      quantity: run.params.quantity

  confirm:
    description: Say whether the total looks right.
    execution: agent
    depends_on: [total]
    prompt: 'The total is {{ context.resources.total.total }}. Does that look right?'
    input_schema:
      type: object
      additionalProperties: false
      required: [ok]
      properties:
        ok:
          type: boolean
```

The `handler` value must match a key in the `handlers` map.

## 3. Check and register

Check the file:

```bash
realm workflow validate ./
```

It prints:

```text
Valid: price v1 (2 steps)
Not checked: 1 template reference(s) on data the workflow declares no shape for, or a context entry only a file adds: confirm.prompt: context.resources.total.total
Extensions: ./registry.mjs (adapters: 0, handlers: 1, processors: 0)
ℹ 1 step ready for structured_output: strict — run 'realm workflow validate --explain' for detail (REALM_NO_NUDGE=1 to silence).
cache: confirm — anthropic 587 chars ≈ 338–765 tokens, with Anthropic's tool text · openai 310 chars ≈ 62–124 tokens (estimates: 2.5–5 chars/token, with margin)
anthropic: when realm agent or realm listen drives a step, realm marks its fixed part for caching, and on steps with tools the conversation at each turn, unless --prompt-cache turns it off; below the model's minimum nothing is cached, silently
openai: on OpenAI's own address realm sends a cache key and, for GPT-5.6 and later, marks the fixed instructions and the stable start of the prompt of each step without tools for 30 minutes, unless --prompt-cache turns it off; otherwise the provider's own rules decide — see https://developers.openai.com/api/docs/guides/prompt-caching (as of 2026-10-16)
anthropic: the cache is kept per workspace (per organization on Bedrock and Google Cloud), as Anthropic's page said on 2026-10-09: drives from different workspaces each pay the write
```

The `cache:` lines are explained under [The cache lines](../reference/cli/realm-workflow.md#the-cache-lines).

Notice the `Extensions` line. It confirms that Realm loaded your file and found one handler. Then register:

```bash
realm workflow register ./
```

## 4. Run it

Start a run with a quantity of 4 from an assistant connected over MCP. The engine runs `total` in the first call, `start_run`, whose reply says so, and the next step's prompt shows the result:

```text
Step 'total' completed. Ready for the agent: 'confirm'.

The total is 50. Does that look right?
```

Version 0.46.0 and earlier say `1 step(s) now available.` instead of naming the step.

The record keeps the handler's input and output:

```text
  1. total                  success   1ms   hash: 4e944dad
     Taken by: ops@server-1 (from the OS user, via mcp-stdio)
     Input:  {"quantity":4}
     Resolved: {"quantity":4}
     Output: {"total":50}
     Code: the project's ./registry.mjs (entry file sha256 5f17a9c3e28d)
```

The `Code:` line says which code ran the step. It was added after version 0.50.0.

## The three ways a handler ends

**Return `{ data: … }` when the work is done.** The object becomes the step's output. Later steps read it as `context.resources.<step>`. Return data for every outcome the workflow should deal with, including "nothing found".

**Throw an error when the step cannot do its work.** The step fails. With a quantity of -1:

```text
Run 'b6a0c3d2-5e4f-4a71-9c8b-2d1e0f3a4b5c' created for workflow 'price'. Step 'total' failed. Run is terminated.
ENGINE_HANDLER_FAILED: Handler 'order_total' threw: quantity must be a positive number, got -1
```

The first line opens with the run's creation after version 0.50.0. The run ends as `failed`, unless the workflow has a step that handles the failure. See [Handle failure](handle-failure.md).

**Return `{ abort: { message } }` when the run should stop on purpose.** This is for a condition you expected, where carrying on makes no sense. With a quantity of 5000:

```text
Phase: aborted
Sealed by: handler_abort (total)
Cause: Handler 'total' aborted the run: Orders over 1000 units are quoted by hand.
```

The run ends as `aborted`, not `failed`, and every later step is skipped.

## If you see something else

- **`Step 'total' is blocked: its handler 'order_totl' is not registered in this runner.`** (on the MCP reply of the call that attempted the step: its `context_hint` for `advance_run` and `execute_step`, its `warnings` for `start_run`; `realm agent` prints `⚠ Step 'total' is blocked: handler 'order_totl' is not registered in this runner. The run is NOT failed.` and under it the commands that bring the run a handler you add or a corrected name). Version 0.46.0 has no `advance_run` and returns this block from `start_run` as a `status: error` reply, not in `warnings`. The `handler` name on the step does not match a key in your `handlers` map. `realm workflow validate` warns about it, with "Did you mean 'order_total'?" (added after version 0.49.0); the step is still blocked when the run reaches it. The run is not ended: correct the name, register again, move the run to the corrected version with `realm run move <run-id> --force`, and the step can run.
- **`Handler step 'total' aborted the run: undefined`** Your handler returned `abort` without a `message`. Use `{ abort: { message: '…' } }`.

## See also

- [Handlers reference](../reference/handlers.md) covers the full interface and the built-in handlers.
- [Project extensions](../reference/project-extensions.md) covers the `extensions` file, including adapters and TypeScript.
- [Test a workflow](test-a-workflow.md)
