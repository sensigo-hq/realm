# Input maps, template expressions and filters

<!-- description: How a workflow file refers to values that exist only during a run: input_map and template expressions, where values come from, and every filter. -->

This page covers the two ways a workflow file refers to values that exist only when a run is under way: `input_map`, which builds the input of an `auto` step, and `{{ … }}` expressions in text fields, with the `{% for %}` loops and `{% if %}` conditions those fields can hold. It lists where values can come from, where each form is allowed, what happens when a value is missing, and all 35 filters.

## Where values come from

| Path starts with               | Holds                                                                         | Available in                      |
| ------------------------------ | ----------------------------------------------------------------------------- | --------------------------------- |
| `run.params.`                  | The parameters the run was started with.                                      | `input_map`, template expressions |
| `context.resources.<step>.`    | The output of an earlier step.                                                | `input_map`, template expressions |
| `workflow.context.<name>`      | The text of a `workflow_context` entry, marked off as `context_wrapper` says. | Template expressions              |
| `workflow.context.<name>.raw`  | The same text with nothing around it.                                         | `input_map`, template expressions |
| `workflow.context.<name>.path` | The place of the run's own copy of the entry, a file or a folder.             | `input_map`                       |

A path goes into a value with dots. A number selects an item of a list, counting from 0. With a step `order` whose output is `{"id": "ord_7", "items": [{"sku": "A-100"}], "customer": {"name": "Ana"}}`:

| Path                                    | Value   |
| --------------------------------------- | ------- |
| `context.resources.order.id`            | `ord_7` |
| `context.resources.order.customer.name` | `Ana`   |
| `context.resources.order.items.0.sku`   | `A-100` |

## `input_map`

`input_map` is allowed on `auto` steps. It builds the input that the step's adapter or handler receives. Each key is a name in that input. Each value is one of three forms:

| Form                    | Result                                                                |
| ----------------------- | --------------------------------------------------------------------- |
| A path, as text         | The value found at the path.                                          |
| A map                   | A map with the same keys, each value built in the same way.           |
| `{ $literal: <value> }` | The value as written: text, a number, true or false, a list or a map. |

This step uses all three:

```yaml
show:
  description: Echo what input_map built.
  execution: auto
  depends_on: [order]
  handler: echo
  input_map:
    sku: run.params.sku
    order_id: context.resources.order.id
    first_item: context.resources.order.items.0.sku
    whole_customer: context.resources.order.customer
    shipping:
      method: { $literal: express }
      to: context.resources.order.customer.name
    tags: { $literal: [urgent, billing] }
    limit: { $literal: 30 }
    looks_like_a_path: { $literal: run.params.sku }
    missing: context.resources.order.nope
```

Started with `{"sku": "A-100"}`, the handler received:

```json
{
  "sku": "A-100",
  "order_id": "ord_7",
  "first_item": "A-100",
  "whole_customer": { "name": "Ana", "tier": "gold" },
  "shipping": { "method": "express", "to": "Ana" },
  "tags": ["urgent", "billing"],
  "limit": 30,
  "looks_like_a_path": "run.params.sku"
}
```

`realm run inspect` shows the built input on the step's `Resolved:` line.

### Rules

- **A path that finds nothing leaves its key out.** In the example, `missing` is not in what the handler received. When the step runs there is no error and no warning — unless the step's `input_schema` requires the key: then the step is refused before its claim (`'<step>' cannot run (input_schema): …`), and its way out names the `input_map` or the `input_schema`. When the file is checked, a path that can never be found is refused and one that may be absent is warned (see [What `validate` checks in `input_map`](#what-validate-checks-in-input_map)). A path without one of the roots above, such as `order.id`, finds nothing, and `validate` refuses it.
- **The text or the place of a file is never left out.** With `workflow.context.<name>.raw`, a step is handed the text its run keeps of a [`workflow_context`](services-profiles-and-context.md#send-the-text-that-was-approved) file, for example the letter a person approved. When the file is missing or is not text, the workflow is refused, or the run's start, or the step: see [A file that cannot be read](services-profiles-and-context.md#a-file-that-cannot-be-read). With `workflow.context.<name>.path` it is handed [the place of the run's copy](services-profiles-and-context.md#run-the-script-and-send-the-file-that-the-run-began-with) of the file or folder, and the same rules hold. Without `.raw` or `.path` the path is refused, also by `realm workflow run`, `realm agent` and `realm listen`: the wrapper is for prompts. The keys and values of [`recall` and `remember`](step-fields.md#what-a-step-remembers-for-later-runs) can read neither. Added after version 0.51.0.
- **A bare list, number, or true or false is refused.** Wrap it in `$literal`.

  ```text
  Invalid workflow: Step 'a': input_map path "tags": expected a string or object, got array (step at line 5)
  ```

- **Keys that start with `$` are reserved.** `$literal` is the only one in use. Any other is refused, when the file is loaded and again when the step runs:

  ```text
  Invalid workflow: Step 'a': input_map path "body": unknown directive '$litteral' — supported directives: $literal. Did you mean '$literal'? To pass literal data containing $-keys, wrap the subtree in $literal. input_map values are context paths, nested maps, or $literal — templated strings are not supported. (step at line 5)
  ```

- **`$literal` stands alone.** A map that has `$literal` and another key is refused: `$literal node must have exactly one key ($literal); found sibling keys`.
- **Maps can be nested 10 deep.** One more is refused: `exceeded maximum nesting depth of 10`.
- **`input_map` does not build text.** A value cannot be made from pieces, and `{{ … }}` expressions are not read here.

## What `validate` checks in `input_map`

`realm workflow validate`, `register` and `watch` check each `input_map` path against what the workflow declares. A path that can never be found is refused, with its line and, where one can be worked out, the right spelling:

```text
⚠ Step 'refund': input_map 'amount_cents' reads 'steps.propose.output.amount_cents', which can never be found: a path starts with 'run.params.' or 'context.resources.<step>.', or is 'workflow.context.<name>.raw' (or '.path'). Write it as 'context.resources.propose.amount_cents'. (line 20)
Invalid: 1 warning, 1 escalated to an error by policy: INPUT_MAP_PATH_UNRESOLVABLE 'amount_cents'
```

A path that may be absent when the step runs gets a warning. Examples: an optional field, a list position, a step that is not a dependency, or a step the trigger rule may let this one run without. `validate` lists a path into data the workflow declares no shape for, such as a handler's output, as not checked. Running a workflow does not refuse these: `realm workflow run`, `realm agent` and `realm listen` print them as warnings. This was added after version 0.49.0.

## Template expressions

A template expression is a path between double braces, optionally followed by filters:

```text
{{ path }}
{{ path | filter }}
{{ path | filter: argument | another_filter }}
```

### Where expressions are read

| Field          | Read when                                                                    | Paths it can use                | Filters | A path that finds nothing                    | An unknown filter                                                                                                                                     |
| -------------- | ---------------------------------------------------------------------------- | ------------------------------- | ------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prompt`       | The step becomes the next action.                                            | All four roots                  | Yes     | The expression is left as written.           | The expression is left as written.                                                                                                                    |
| `gate.message` | The gate opens.                                                              | All four roots                  | Yes     | The step stops: `GATE_MESSAGE_UNRESOLVABLE`. | The step stops: `FILTER_UNKNOWN`.                                                                                                                     |
| `display`      | `realm agent` prints the step's result, and a surface shows the step's gate. | Fields of the step's own output | Yes     | Nothing is printed in its place.             | The expression is left as written; where values show as their shapes (the Slack post, log mode), a value that is not a list or a map shows its shape. |

`instructions` are read for expressions only on a step with a gate, when the gate opens; on other steps they, and `description` always, are passed on as written.

A prompt with these lines:

```yaml
prompt: |
  Order {{ context.resources.order.id }} for {{ context.resources.order.customer.name | upper }}.
  Items: {{ context.resources.order.items | pluck: "sku" | and_join }}.
  Not there: {{ run.params.nope }}.
  Unknown filter: {{ run.params.sku | shout }}.
```

was delivered as:

```text
Order ord_7 for ANA.
Items: A-100 and B-200.
Not there: {{ run.params.nope }}.
Unknown filter: {{ run.params.sku | shout }}.
```

A gate message is stricter, because a person decides from it. With a path that finds nothing, the gate does not open:

```text
GATE_MESSAGE_UNRESOLVABLE: gate.message has unresolvable references: context.resources.order.customer.city
```

and with a filter that does not exist:

```text
FILTER_UNKNOWN: gate.message uses unknown filter 'shout'
```

In both cases the run stays open, with the step not done. `realm workflow validate`, `register` and `watch` refuse a filter Realm does not have, an argument no value accepts, and a templated field that is not text; in an approval question and in `display`, a path that can never be found is refused, and so is a path in an approval question that may be missing, unless `| default` comes first in its filters and the filters after it take its value; in a prompt and in step instructions, a placeholder that starts with `context`, `run` or `workflow`, or names one of the workflow's steps the way `when` or another tool writes it (`review.risk`, `steps.review.output.risk`, `$settlement.review.failed`), is checked too: refused when its path can never be found, a warning when it may be missing; any other placeholder there is left alone, as text for the model. This was added after version 0.49.0.

In `display`, a path is a field of the step's own output, without a root: `{{ note }}`. Filters work as in other templates: `{{ note | upper }}`, and `default` fills a missing value. A filter that cannot apply to a value that is there leaves the placeholder as written; where values show as their shapes, a value that is not a list or a map shows its shape. In `display`, a list or a map is written as JSON on one line. This was added after version 0.49.0. With this template:

```yaml
display: 'Note: {{ note }} / upper: {{ note | upper }} / other step: {{ context.resources.order.id }}'
```

`realm agent` printed:

```text
Note: Pack with care. / upper: PACK WITH CARE. / other step:
```

### How a value is written into text

- Text is inserted as it is.
- A number, or true or false, is written as it would be in JSON.
- A list or a map is written as JSON, indented by two spaces.

### Filters

A filter takes the value on its left and gives a new value. Filters are applied from left to right. An argument follows the filter's name after a colon. Several arguments are separated by commas. An argument that contains a space or a comma goes in quotes. Written without quotes, a number (`0`, `-3`, `1.5`, `2e3`; `007` stays text), `true` or `false` given to `default` keeps its type, so `| default: 0 | round: 2` gives `0.00`; in quotes it is text. Quote a long code: a whole number of more than 15 digits can lose its last digits.

If a filter is given a kind of value it does not work on, the whole expression is left as written. `default` is not reached in that case: it replaces a value that is missing, not a filter that could not be applied. A value that Realm hides whole is shown as `[REDACTED]` instead: it is hidden before any filter runs, and no filter changes it.

In the examples, `s.` stands for `context.resources.scan.`, and `⏎` marks a line break in the result.

| Filter          | Argument                                                          | Works on           | Example                                                         | Result                      |
| --------------- | ----------------------------------------------------------------- | ------------------ | --------------------------------------------------------------- | --------------------------- |
| `bullets`       | none                                                              | a list             | `s.tags \| bullets`                                             | `• urgent⏎• billing`        |
| `join`          | separator; `, ` if left out                                       | a list             | `s.tags \| join: " / "`                                         | `urgent / billing`          |
| `default`       | the value to use                                                  | any value, or none | `s.missing \| default: "none"`                                  | `none`                      |
| `upper`         | none                                                              | text               | `run.params.repo \| upper`                                      | `SENSIGO/REALM`             |
| `lower`         | none                                                              | text               | `s.code \| lower`                                               | `database_down`             |
| `capitalize`    | none                                                              | text               | `s.title \| capitalize`                                         | `Refund request`            |
| `truncate`      | the longest length                                                | text               | `s.summary \| truncate: 30`                                     | `The customer was charged…` |
| `pluck`         | the key to take from each item                                    | a list             | `s.findings \| pluck: "title" \| join`                          | `Typo, Broken link, Typo`   |
| `count`         | none                                                              | a list             | `s.findings \| count`                                           | `3`                         |
| `limit`         | how many items to keep                                            | a list             | `s.nums \| limit: 2 \| join`                                    | `3, 1`                      |
| `compact`       | none                                                              | a list             | `s.gaps \| compact \| join`                                     | `a, b`                      |
| `round`         | decimal places; 0 if left out                                     | a number           | `s.price \| round: 1`                                           | `1234.6`                    |
| `floor`         | none                                                              | a number           | `s.price \| floor`                                              | `1234`                      |
| `ceil`          | none                                                              | a number           | `s.price \| ceil`                                               | `1235`                      |
| `abs`           | none                                                              | a number           | `s.neg \| abs`                                                  | `4.2`                       |
| `number_format` | decimal places; 0 if left out                                     | a number           | `s.price \| number_format: 2`                                   | `1,234.57`                  |
| `percent`       | decimal places; 0 if left out                                     | a number           | `s.ratio \| percent: 1`                                         | `85.7%`                     |
| `replace`       | the text to find, the text to put                                 | text               | `run.params.repo \| replace: "/", " / "`                        | `sensigo / realm`           |
| `yesno`         | a word for true and one for false; `yes` and `no` if left out     | true or false      | `s.ok \| yesno: "Active", "Inactive"`                           | `Active`                    |
| `and_join`      | none                                                              | a list             | `s.tags \| and_join`                                            | `urgent and billing`        |
| `trim`          | none                                                              | text               | `s.padded \| trim`                                              | `hi`                        |
| `first`         | none                                                              | a list             | `s.tags \| first`                                               | `urgent`                    |
| `last`          | none                                                              | a list             | `s.tags \| last`                                                | `billing`                   |
| `sum`           | none                                                              | a list of numbers  | `s.nums \| sum`                                                 | `6`                         |
| `flatten`       | none                                                              | a list             | `s.nested \| flatten \| join`                                   | `1, 2, 3`                   |
| `split`         | the text to split at                                              | text               | `s.csv \| split: "," \| compact \| join: "+"`                   | `a+b++c`                    |
| `where`         | a field, then the value it must equal                             | a list             | `s.findings \| where: "title", "Typo" \| count`                 | `2`                         |
| `sort`          | none; or a field, then `"up"` (when left out) or `"down"`         | a list             | `s.findings \| sort: "title", "down" \| pluck: "title" \| join` | `Typo, Typo, Broken link`   |
| `unique`        | none                                                              | a list             | `s.findings \| pluck: "title" \| unique \| join`                | `Typo, Broken link`         |
| `title`         | none                                                              | text               | `s.title \| title`                                              | `Refund Request`            |
| `code`          | none                                                              | text               | `s.code \| code`                                                | `DATABASE_DOWN`             |
| `indent`        | how many spaces                                                   | text               | `s.text \| indent: 2`                                           | `  line one⏎  line two`     |
| `date`          | `short`, `long`, `iso`, `time` or `datetime`; `short` if left out | text               | `s.when \| date: "long"`                                        | `January 28, 2026`          |
| `from_now`      | none                                                              | text               | `s.when \| from_now`                                            | `246 days ago`              |
| `duration`      | none                                                              | a number           | `s.ms \| duration`                                              | `1m 23s`                    |

`date` and `from_now` read text in the ISO 8601 form, such as `2026-01-28T14:05:00Z`, and write in UTC. The five forms of `date` give:

| Argument   | Result                |
| ---------- | --------------------- |
| `short`    | `Jan 28, 2026`        |
| `long`     | `January 28, 2026`    |
| `iso`      | `2026-01-28`          |
| `time`     | `14:05`               |
| `datetime` | `Jan 28, 2026, 14:05` |

`from_now` says how long before or after the reply's time (its `basis.as_of`) the date is, in a step's `prompt` and `instructions`, which are rendered for each reply. In a gate's `message`, which Realm stores on the run and shows later, it writes the date itself, such as `2026-01-28T14:05:00.000Z` (added after version 0.48.0, which read this computer's clock for both). In `display` it writes the date itself too (added after version 0.49.0). The result shown for `from_now` is for a reply on 1 October 2026.

`bullets`, `first`, `last` and `and_join` on an empty list leave the expression as written; in `display`, they show nothing.

`where` keeps the items whose field equals the value, as `==` in [`when`](conditions.md) does: a text goes in quotes; a number, `true`, `false` or `null` is written bare. `sort` with a field puts numbers in number order, then texts; items without the field come last. A field may be a path, such as `"author.name"`. `sort` with no argument compares the items as text.

## Loops and conditions

A `prompt`, `instructions` on a step with a gate, `gate.message` and `display` can repeat a part once for each item of a list, and print a part only when a condition holds. This was added after version 0.50.0.

```text
{% for <name> in <path> %} … {% else %} … {% endfor %}
{% for <name> in <path> | where: "<field>", <value> | sort: "<field>", "down" | limit: 5 %} … {% endfor %}
{% if <condition> %} … {% elif <condition> %} … {% else %} … {% endif %}
```

With a step `review` whose output is `{"findings": [{"location": "api.ts:12", "issue": "token is logged", "severity": "high", "score": 7}, {"location": "ui.ts:3", "issue": "typo", "severity": "low", "score": 1}, {"location": "db.ts:40", "issue": "no transaction", "severity": "high", "score": 9, "note": "seen twice"}]}`, this prompt:

```yaml
prompt: |
  Fix these findings:
  {% for f in context.resources.review.findings | where: "severity", "high" | sort: "score", "down" %}
  {{ loop.index }}. {{ f.location }}: {{ f.issue }}{% if f.note %} ({{ f.note }}){% endif %}
  {% else %}
  Nothing to fix.
  {% endfor %}
```

was delivered as:

```text
Fix these findings:
1. db.ts:40: no transaction (seen twice)
2. api.ts:12: token is logged
```

and, when `findings` was `[]`, as:

```text
Fix these findings:
Nothing to fix.
```

### Loops

- `{{ f }}` and `{{ f.field | filter }}` read the item. Every other path works as it does outside the loop. Loops can sit inside loops; the inner name wins over an outer one that is the same.
- `loop.index` counts from 1; `loop.first`, `loop.last` and `loop.length` belong to the innermost loop. `loop.length` counts what is left after the filters.
- `context`, `run`, `workflow` and `loop` can't be an item's name.
- A loop takes the filters `where`, `sort`, `unique`, `compact` and `limit`, and no other.
- A text, a number or a map where a list is expected counts as one item.
- A line that holds only a `{% … %}` tag is left out.

**Empty and missing differ.** An empty list, or `null`, prints the `{% else %}` part, or nothing. A missing list prints the `{% else %}` part too; without one, and with no `{% if %}` around that tests the list, an approval question does not open, a prompt and instructions keep the loop as written, and `display` shows nothing.

### Conditions

A condition is a name, or a name, one of `==`, `!=`, `>`, `>=`, `<`, `<=`, and a value or another name. `not`, `and` and `or` join them; `not` binds first, then `and`, then `or`. It compares as [`when`](conditions.md) does, with these differences:

- A name is written as a template writes it: `context.resources.review.risk`, an item (`f.severity`), `loop.index`; in `display`, a field of the step's output.
- A text goes in quotes. A word without quotes is a name.
- A missing value is false, and so is a comparison with one; `== null` is true for it. A condition never stops a question from opening.

A name alone counts as it does in `when`, except that an empty list or an empty map counts as false in a text, while `when` counts it as true.

### Which tags Realm runs

In an approval question and in `display`, every tag is Realm's. In a prompt and in instructions, a loop or a condition is Realm's when one of its paths starts with `context`, `run` or `workflow`, or when it sits inside a loop of Realm's. Any other is sent as written, so a prompt can teach a model to write templates.

### Hidden values

Each value is hidden before anything else happens to it, inside a loop as outside. Where a condition, `where`, or `sort` needs a value the reader may not see, Realm prints neither branch and no list, only `[not shown: this depends on a hidden value]`, once for each outermost loop.

### Limits

A loop makes at most 1,000 items, one text 10,000 items, and loops write at most 400,000 characters into one text. Past a limit the loop stops after its last whole item and says so: `…[cut: 1000 of 2345 items]`. An approval question with a loop or a condition that is too long is cut at its end. The part of a prompt that Realm marks for caching ends where its first loop or condition starts.

### What Realm does not have

`set`, `include`, macros, `break`, `{%-`, `offset`, `reversed` and `{{#each}}`; in a condition, brackets, `in` (write `or`), `is` (write `== null` or `!= null`) and filters.

### What `validate` checks

`realm workflow validate`, `register` and `watch` judge loops and conditions by the rules of the other template expressions. A path in a loop's tag, in a condition, or in the field of `where` or `sort`, and an item's field such as `f.isue`, is refused when it can never be found. A loop's list and an item's field that may be missing are refused in an approval question and warned about elsewhere; an `{% else %}` on the loop stands for a missing list, and an `{% if %}` that tests a field, alone or compared with anything but `== null`, joined by `and` if at all, covers that field inside it, printed or looped over. Also refused: a loop over a value whose schema can never be a list; a tag that is not closed or is one too many; a tag or a condition Realm cannot read; and, in `display`, a word without quotes that the step's schema declares no field for. A tag that is not Realm's in a prompt or instructions gets a warning, one for each field. With a `review` schema that allows no other fields in a finding, a misspelled `{{ f.isue }}` in the prompt above is refused:

```text
⚠ Step 'report': prompt reads 'f.isue' in '{{ f.isue }}', which can never be found: step 'review' has no field 'isue' there, and its schema allows no other fields, so the model is sent the placeholder as written. Did you mean 'issue'? (line 29)
```

## See also

- [Step fields](step-fields.md)
- [Gates](gates.md) covers `gate.message`.
- [Services, profiles and context](services-profiles-and-context.md) covers `workflow_context` and step templates (`use_template`).
