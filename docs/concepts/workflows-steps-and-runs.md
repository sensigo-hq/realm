# Workflows, steps and the run record

<!-- description: The workflow file, the registered copy, the run and the run record: what each one is, how they relate, and which one a command reads or changes. -->

Realm has four things you will meet in every command: the workflow file, the registered copy, the run, and the run record. This page explains what each one is and how they relate, so that you know which one a command is reading or changing.

## The workflow file

A workflow is a YAML file, usually named `workflow.yaml`. It has an `id`, a `name`, a `version`, and a list of steps:

<!-- prettier-ignore -->
```yaml
id: my-first
name: "my-first"
version: 1

steps:
  step_one:
    description: "First step — replace with your own"
    execution: agent
    input_schema:
      type: object
      additionalProperties: false
      required: [result]
      properties:
        result:
          type: string

  step_two:
    description: "Second step"
    execution: auto
    depends_on: [step_one]
```

The file is yours. You keep it in your project and under version control.

## Steps

A step is one unit of work. Its name is the key under `steps`. Three fields matter most:

- `description` says what the step is for. An agent is shown this text.
- `execution` says who performs the step. There are [four kinds](step-kinds.md).
- `depends_on` lists the steps that must finish first. Steps with nothing in common can be listed in any order: the dependencies decide when each one runs, not the order in the file.

## The registered copy

`realm workflow register` reads your file, checks it, and stores a copy in the Realm home's store (`~/.realm/realm.db`), under the workflow's `id`. Commands that take a workflow by name, and AI clients, read this copy, not your file.

Two things follow from that.

**Edits do nothing until you register again.** Changing `workflow.yaml` does not change what runs until you run `realm workflow register` once more. While you are editing, `realm workflow watch` registers on every save.

**An open run keeps the version it began with.** Registering again makes the new text the newest version, and runs started from then on use it. A run that is already open goes on with the text it started from, and ends by it: a refund that began with two approvals still asks for both after you take the second one out of the workflow. So you can register a change at any time. When it leaves open runs behind, `realm workflow register` says so:

```text
Registered: refund v1 (2 steps)
1 open run stays on an earlier version, changed today. See what moving it would change: realm run move --workflow refund
```

To bring an open run to the newest version, move it. `realm run move <run-id>` shows what would change before anything does. See [Move an open run to a new version](../guides/operate-runs.md#move-an-open-run-to-a-new-version).

To see which version a run is on, look at the `Version` line of `realm run inspect <run-id>`. It counts the times the workflow was registered:

```text
Version: copy 1 of refund, registered 5s ago (2026-12-27T12:20:06Z). The newest is copy 2: realm run move c41a0c79-7d79-4f3b-a714-ff73e1402cb1 shows what it would change.
```

**An open run keeps its code too.** A step can run code of your project: a handler or an adapter in `pay.ts`, say. A run goes on with the code as it was when the run started, so you can save a change to `pay.ts` while refunds are waiting: those refunds are paid by the code they began with, and new ones by the new code. The move brings the newest version and today's code together. See [Which code a run runs](../reference/project-extensions.md#which-code-a-run-runs).

If the open runs of a workflow should always take the newest version and today's code, write [`open_runs: follow`](../reference/workflow/top-level-fields.md#open_runs) in its file.

The `version` field in the file does not decide any of this. It is a label you set for people to read. Realm tells versions apart by their text, and keeps every text that was registered.

This was added after version 0.51.0. Up to 0.51.0, a run read the registered copy, and the project's code, each time it moved, so registering a change or saving a code file also changed the runs that were open.

## Runs

A run is one execution of a workflow. Each run has an ID, the parameters it was started with, and a **phase**:

| Phase          | Meaning                                                                            |
| -------------- | ---------------------------------------------------------------------------------- |
| `running`      | Work remains, and nothing is waiting on a person.                                  |
| `gate_waiting` | The run is stopped at a human gate.                                                |
| `completed`    | The run reached its end.                                                           |
| `failed`       | A step failed and nothing in the workflow recovered.                               |
| `aborted`      | The workflow itself stopped the run, by a rule in it.                              |
| `abandoned`    | The run was abandoned (`realm run abandon`, `abandon_run` or `realm run cleanup`). |

The last four are final. [Evidence](evidence.md) explains each ending.

One workflow can have many runs at the same time. They do not share anything except the registered copy.

## The run record

Every run has one record in the Realm home's store, under the run ID. This is the run record. It holds:

- the parameters the run started with;
- which steps completed, failed or were skipped, and why a step was skipped;
- one evidence entry for each step that ran: what went in, what came out, how long it took, and a hash of the output;
- the phase, and for a finished run, what ended it.

`realm run inspect <run-id>` prints the record. `realm run list` lists the runs.

The record is a row in the store file. A connection that leaves triggers on cannot change a run's identity or rewrite an evidence entry; a change made by SQL outside Realm that leaves a valid record is not detected. See [Evidence](evidence.md).

## Running without registering

`realm workflow run <path>` runs a workflow straight from the file, without a registered copy. This is for trying a workflow by hand. `realm run inspect` then cannot show the workflow's details and says so, until you register it.

## See also

- [The four step kinds](step-kinds.md)
- [Order and routing](order-and-routing.md)
- [`realm workflow` command reference](../reference/cli/realm-workflow.md)
- [Top-level fields of the workflow file](../reference/workflow/top-level-fields.md)
