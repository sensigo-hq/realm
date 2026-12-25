# Conditions: `when`, `preconditions`, `abort_unless`

<!-- description: How conditions are written for when, preconditions and abort_unless: the operators, how values of different kinds compare, and where the three fields differ. -->

Three step fields take conditions: `when`, `preconditions` and `abort_unless`. This page gives the one way conditions are written, the operators, what each comparison does with values of different kinds, and where the three fields differ. Every result in the tables comes from a run.

## The three fields

| Field           | Allowed on               | Checked when                         | If a condition is false                     |
| --------------- | ------------------------ | ------------------------------------ | ------------------------------------------- |
| `when`          | `auto`, `agent`, `guard` | The steps it depends on are settled. | The step is skipped.                        |
| `preconditions` | `auto`, `agent`          | Someone tries to run the step.       | The step is blocked. It can be tried again. |
| `abort_unless`  | `guard`                  | The guard runs.                      | The run is aborted.                         |

Each field takes one condition, or a list. In a list, every condition must be true. `preconditions` must be a list, even for one condition.

## How a condition is written

```text
<path> <operator> <value>
<path>
```

- **Path.** A step's name, a dot, and a field of that step's output: `classify.category`. Deeper fields and list items follow with more dots: `order.customer.name`, `order.items.0.sku`. Two other roots exist: `run.params.<name>` for the run's parameters (read by `when` only: in `preconditions` or `abort_unless` it is refused when the file is loaded), and `$settlement.<step>.<field>`, described [below](#settlement).
- **Operator.** One of `==`, `!=`, `>`, `>=`, `<`, `<=`.
- **Value.** Text in single or double quotes, a number, `true`, `false` or `null`.
- **A path alone** is true when its value counts as true. `preconditions` does not accept this form.

Paths here are shorter than in `input_map` and in template expressions. There, a step's output is `context.resources.classify.category`. In a condition that form is refused:

```text
Invalid workflow: Step 'c': 'when' reads 'context.resources.classify.category', the form input_map uses. A condition names a step's output as '<step>.<field>', so the path always reads as missing, whatever that step outputs. Write it as 'classify.category', then register the workflow again. (step at line 8)
```

There is no `and`, `or` or `not`. For "and", use a list:

```yaml
when:
  - 'extract.found == true'
  - 'resolve.store != null'
```

A condition that contains `and` or `or` is refused, and the message shows the list to write in its place:

```text
Invalid workflow: Step 'c': 'when' uses unsupported 'and' — write it as a list:
  when:
    - "a.x == 1"
    - "a.y == 2" (step at line 11)
```

For "or", use two steps, or a step with `trigger_rule: one_success`. See [Order and routing](../../concepts/order-and-routing.md).

A condition inside a text (`{% if %}`) is different: it writes paths as templates do (`context.resources.classify.category`), it takes `not`, `and` and `or`, and a name alone that is an empty list or an empty map counts as false there, while `when` counts it as true. See [Loops and conditions](input-map-and-templates.md#loops-and-conditions).

## What each comparison gives

These results are from one run. A step named `data` produced this output:

```json
{
  "n": 5,
  "numstr": "5",
  "price": 9.99,
  "neg": -4.2,
  "s": "billing",
  "t": true,
  "f": false,
  "z": 0,
  "e": "",
  "nul": null,
  "list": ["a"],
  "empty_list": [],
  "obj": { "k": 1 }
}
```

Each condition below was the `when` of its own step. `true` means that step ran; `false` means it was skipped.

**Comparing numbers**

| Condition            | Result | Note                                                             |
| -------------------- | ------ | ---------------------------------------------------------------- |
| `data.n == 5`        | true   | `n` is the number 5.                                             |
| `data.n == '5'`      | false  | A number is never equal to text.                                 |
| `data.numstr == '5'` | true   | `numstr` is the text `5`.                                        |
| `data.numstr == 5`   | false  | Text is never equal to a number.                                 |
| `data.n != 5`        | false  |                                                                  |
| `data.n > 3`         | true   |                                                                  |
| `data.n >= 5`        | true   |                                                                  |
| `data.n < 5`         | false  |                                                                  |
| `data.n <= 5`        | true   |                                                                  |
| `data.price >= 9.99` | true   |                                                                  |
| `data.neg < -1`      | true   | `neg` is −4.2.                                                   |
| `data.s > 3`         | false  | `>`, `>=`, `<` and `<=` are false unless both sides are numbers. |

**Comparing text and true or false**

| Condition             | Result | Note                                           |
| --------------------- | ------ | ---------------------------------------------- |
| `data.s == 'billing'` | true   |                                                |
| `data.s == "billing"` | true   | Double quotes work too.                        |
| `data.s == billing`   | true   | A word without quotes is read as text.         |
| `data.s == 'Billing'` | false  | Upper and lower case differ.                   |
| `data.s != 'billing'` | false  |                                                |
| `data.s == 'a >= b'`  | false  | An operator inside quotes is part of the text. |
| `data.t == true`      | true   |                                                |
| `data.f == false`     | true   |                                                |
| `data.t == 'true'`    | false  | true is not the text `true`.                   |

**A path alone**

| Condition         | Result | Note                                       |
| ----------------- | ------ | ------------------------------------------ |
| `data.t`          | true   | true                                       |
| `data.f`          | false  | false                                      |
| `data.z`          | false  | The number 0.                              |
| `data.e`          | false  | Empty text.                                |
| `data.nul`        | false  | null                                       |
| `data.missing`    | false  | There is no such field.                    |
| `data.list`       | true   | A list, even an empty one, counts as true. |
| `data.empty_list` | true   |                                            |
| `data.obj`        | true   | A map counts as true.                      |

**Missing values and `null`**

| Condition              | Result | Note                                                                  |
| ---------------------- | ------ | --------------------------------------------------------------------- |
| `data.missing == null` | true   | True when the value is missing or null.                               |
| `data.nul == null`     | true   |                                                                       |
| `data.missing != null` | false  |                                                                       |
| `data.n != null`       | true   | True when the value is present and not null.                          |
| `data.missing == 'x'`  | false  | Any other comparison with a missing value is false.                   |
| `data.missing != 'x'`  | false  | This one too: `!=` does not become true because the value is missing. |
| `data.missing > 1`     | false  |                                                                       |

**Deeper paths, run parameters and `$settlement`**

| Condition                                      | Result | Note                                   |
| ---------------------------------------------- | ------ | -------------------------------------- |
| `data.obj.k == 1`                              | true   |                                        |
| `data.list.0 == 'a'`                           | true   | A number selects an item of a list.    |
| `run.params.mode == 'live'`                    | true   | The run was started with `mode: live`. |
| `run.params.absent == null`                    | true   |                                        |
| `$settlement.data.failed == false`             | true   |                                        |
| `$settlement.data.settled_by_default == false` | true   |                                        |
| `$settlement.data.validation_rejections == 0`  | true   |                                        |

## Where the three fields differ

The table above is for `when`. The same conditions were run as `preconditions` and as `abort_unless`. They agree except here:

| Condition form                                                 | `when`                           | `preconditions`                 | `abort_unless`                                |
| -------------------------------------------------------------- | -------------------------------- | ------------------------------- | --------------------------------------------- |
| A path alone                                                   | Accepted                         | Refused when the file is loaded | Accepted                                      |
| `<path> == null`                                               | True for a missing or null value | False                           | False                                         |
| `run.params.<name>`                                            | Read                             | Refused when the file is loaded | Refused when the file is loaded               |
| A field the step did not output                                | The condition is false           | The condition is false          | The run fails. It is not recorded as aborted. |
| A path that starts with no step, `run.params` or `$settlement` | Refused when the file is loaded  | Refused when the file is loaded | Refused when the file is loaded               |
| A path to a step not in `depends_on`                           | Refused when the file is loaded  | Accepted                        | Accepted                                      |

So a test for a missing value belongs in `when`. In `preconditions` and `abort_unless`, `null` is not understood: `== null` is false even when the value is null.

A path alone in `preconditions` is refused:

```text
Step 'c17': precondition 'data.t' must be a comparison (e.g. "step.field >= 1"). (step at line 95)
```

## What a false condition looks like

**`when`.** The step is listed as skipped, and the record keeps each condition with the value it found:

```json
{
  "kind": "when_false",
  "expression": "data.n == '5'",
  "leaves": [{ "leaf": "data.n == '5'", "lhs_present": true, "resolved_value": 5, "passed": false }]
}
```

**`preconditions`.** Running the step returns `status: blocked`, and says which condition failed and what it found:

```text
status: blocked
Precondition failed for step 'c04'.
Precondition failed: 'data.n != 5'. Resolved value: 5.
```

The run stays open. When the step does run, its record shows each precondition and the value it found: `preconditions: data.n == 5 → true (5)`.

**`abort_unless`.** The run ends as `aborted`. The guard's record lists every condition, and the steps after it are skipped:

```text
Phase: aborted
Sealed by: guard_abort (check)
Skipped: check, after
  check: guard_abort
```

When a guard's path finds nothing, the run ends as `failed`:

```text
Guard step 'check' failed with a resolution error. Run is terminated.
```

## `$settlement`

`$settlement.<step>` says how a step was settled. It has an entry for every step that completed or failed, and none for a step that was skipped or has not finished.

| Field                   | Type                            | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `failed`                | true or false                   | The step failed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `settled_by_default`    | true or false                   | The step was completed with its declared default answer: after too many refused answers, or, with `on_model_failure: default`, after its model request failed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `validation_rejections` | whole number                    | How many of the step's answers were refused before it settled.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `failure_kind`          | transient, permanent, or absent | Why the step's model request failed, when the step has `on_model_failure` and settled through it: transient (a later try might pass) or permanent (it will fail the same way). Absent on every other step, including one completed with its default answer after refused answers: read it with `\| default` in a template.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `message`               | text, or absent                 | The failure's own message, when the step failed, or when it took its default answer after its model request failed (`on_model_failure: default`): a provider's text for a model request, a handler's or an adapter's for an `auto` step, or Realm's own sentence when Realm failed the step (for example, when its answers were refused too often). It is the text as the record keeps it: for a handler, `Handler '<name>' threw: <its text>`; for a model request, the provider's status and text, such as `503 The server is overloaded`. A model request's message is the first 500 characters `realm agent` kept; a handler's or an adapter's text over 500 characters reads `‹N characters, not kept›`. Absent on every other step: read it with `\| default` in a template. It is the failure's own text, so it can carry anything the failed request echoed back. Under `realm mcp` or `realm serve` with `--failure-text hidden`, an assistant sees a copy of it in a prompt, an approval question, a gated step's instructions or a condition's value as its length only (see [What the assistant sees](../mcp/run-state-and-health.md#failure-text)). |

```yaml
cleanup:
  description: Undo the extract if it failed.
  execution: auto
  depends_on: [extract, transform]
  trigger_rule: all_done
  when: '$settlement.extract.failed == true'
  handler: compensate_extract
```

`trigger_rule: all_done` is needed here. Under the default rule the step is skipped as soon as a step it depends on fails, so the condition could never be true. The loader refuses that combination:

```text
Invalid workflow: Step 'c': 'when' condition "$settlement.a.failed == true" can never be true — under the default 'all_success' trigger rule, 'a' can never be in failed_steps when this step is evaluated (…). To run this step when 'a' fails, set trigger_rule to one of: all_done, one_failed, all_failed. (step at line 11)
```

In `input_map` and template expressions, the same values are at `context.resources.$settlement.<step>.<field>`.

Because a skipped step has no entry, `$settlement.<step>.failed == null` in a `when` is true exactly when that step was skipped or has not settled.

## Rules the loader applies

- A `when` path must start with `run.params`, or with a step listed in the step's own `depends_on`. A `$settlement` path must name such a step too: `'$settlement' paths must reference a direct dependency (one-hop rule)`.
- A `when` path is also checked against what the workflow declares: a field a closed schema does not have, a `$settlement` field other than its five, or a parameter a closed `params_schema` does not have is refused, and so is a comparison of a gate's `choice` with a choice the gate does not offer (for a gate that offers `refund` and `deny`, `approve.choice == 'refnd'` gets "Did you mean 'refund'?"). A path that may be absent gets a warning, unless the condition tests it with `== null` or `!= null`, or reads `$settlement`. Running a workflow does not refuse these. This was added after version 0.49.0.
- On an `auto` or `agent` step, a `preconditions` path, and on a guard, an `abort_unless` path, must start with a step of the workflow, or with `$settlement`. A `run.…` path, a `context.…` path and a name that is no step are refused, each with what to write instead.

  ```text
  Invalid workflow: Step 'c': precondition 'run.params.mode == 'live'' reads 'run.params.mode', the run's input. A precondition reads only what the workflow's steps recorded, never the run's input, so it could never be true and the step could never run. To skip the step when the input says so, put the condition under 'when'; to refuse a run whose input does not fit, declare it in params_schema. Then register the workflow again. (step at line 8)
  ```

  On a step with no `depends_on`, the refusal names only `params_schema`: a first step whose `when` is false leaves the run with nothing to run. A guard that reads the run's input is told to declare it in `params_schema`, which refuses such a run when `start_run` or `realm workflow run` starts it; `realm workflow test` does not check it yet.

- `preconditions` must be a list: `'preconditions' must be an array of strings`.
- A `when` list must not be empty: `'when' array must not be empty`.
- A step cannot be named `run`, `context` or `$settlement`: `Step name 'run' is reserved and cannot be used as a step identifier`.
- A misspelt field of a handler's output is not checked, and one of a schema that allows other fields gets only a warning: when the workflow runs, each is a path that finds nothing.

## See also

- [Order and routing](../../concepts/order-and-routing.md) explains how `depends_on`, `trigger_rule`, `when` and `preconditions` work together.
- [Step fields](step-fields.md)
- [Agent-step controls](agent-step-controls.md) covers the default answer that `settled_by_default` reports.
