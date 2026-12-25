# `realm memory`

<!-- description: Reference for realm memory list, which counts what each workflow has saved for its later runs, realm memory forget, which deletes what one workflow saved under one key, such as one customer, and realm memory purge, which deletes saved entries past their keep time, or older than an age in one workflow. -->

`realm memory` shows and clears what steps with [`remember`](../workflow/step-fields.md#what-a-step-remembers-for-later-runs) have saved in the Realm home. It has three subcommands, [`list`](#list), [`forget`](#forget) and [`purge`](#purge). This page was added after version 0.50.0.

An entry past its keep time (`keep_days`) is no longer looked up by any run, but it stays in the store until you delete it: Realm deletes no saved entry without a command. A saved entry also outlives its run: `realm run purge` deletes runs and leaves what they saved.

## `list`

`realm memory list`

Counts what is saved, per workflow and memory. It takes no flags.

```text
refunds · offers (key: customer_email)
  1 entry under 1 key, 1 past its keep time · oldest 2026-03-01, newest 2026-03-01
support · offers (key: customer_email)
  3 entries under 2 different keys, none past their keep time · oldest 2026-03-01, newest 2026-04-05
```

The first line names the workflow, the memory and the names of the key's parts. When the workflow's key changed over time, each set of names is shown: `(key: customer_email, or customer_email + order_id)`. The dates are in UTC. A workflow that is no longer registered is listed too.

`1 held for a run` after the counts means that a run has [reserved a key](../workflow/step-fields.md#make-one-offer-when-two-runs-overlap) and hasn't saved under it yet: another run that asks for the same key is told that this one has it. A memory where a key is held and nothing is saved yet shows `no entries, 1 held for a run`, without the names of the key's parts.

The list never shows a key's text, such as a customer's email address, or a saved value. With nothing saved it prints `No workflow has saved memory.`

**Exit code:** 0. 1 if the store cannot be read.

## `forget`

`realm memory forget <workflow> [--memory <name>] [--force]`

Deletes what one workflow saved under one key. Maria writes to the shop: forget me. The shop's workflow `support` saves its offers under `customer_email`, so the operator types her address, once:

```bash
realm memory forget support --force
```

```text
Type the key, one part per line, as name=value, for example customer_email=<address>. End with an empty line.
customer_email=maria@shop.example

Forgot this key in 'support': offers 2 entries.
These runs saved them and still hold the key and their messages: 64333127-4e1f-4c13-9c14-7e1e1e79d989, e971d31d-b8f2-4577-b2e4-3008054005e5. To delete one that has ended: realm run purge <id> --force.
Other runs may still hold this key: runs that only looked it up, runs still open, and runs whose entries were cleared before. An open run can save it again; run this command again once it has ended.
```

| Argument or flag  | What it does                                                                |
| ----------------- | --------------------------------------------------------------------------- |
| `<workflow>`      | The workflow's `id`.                                                        |
| `--memory <name>` | Only this memory. Without it, every memory of the workflow.                 |
| `--force`         | Deletes. Without it, `forget` says what it would delete and writes nothing. |

**The key** is read from standard input, never from an argument, because a terminal keeps its history. Give every part of the key, one per line, as `name=value`; `realm memory list` shows the names. The value is compared exactly: capitals and spaces count. From a file, the same lines, and the command asks nothing:

```bash
realm memory forget support --force < key.txt
```

Don't use `echo … |` for it: that leaves the address in the shell's history. The command never prints a key's value, also not in an error.

**What it deletes,** in one step: the entries saved under exactly this key, and the hold a run has on it. A hold is a [reservation](../workflow/step-fields.md#make-one-offer-when-two-runs-overlap) that a workflow with `reserve` makes; the run that has it is named: `offers 2 entries and the hold of run <id>`. Deleting the hold does not stop that run: it can still send and save, unless another run has reserved the key or saved under it by then. It also records that the key was forgotten, so a later import of an exported run does not bring the entries back.

**What stays:**

- The runs. The command names those that saved the entries; each still holds the key. Delete them with [`realm run purge`](realm-run-acting.md#purge) once they have ended.
- Runs it cannot name: those that only looked the key up, and those whose entries were deleted before.
- Exports and backups made earlier. **Importing an old export into another store brings the entry back, and so does restoring an old backup: run the command there again.**

An open run can save the key again. Run the command again once that run has ended.

**The text on disk.** With `--force` it leaves `realm.db` and `realm.db-wal` as after [`purge`](#purge), and the same two lines say when another process prevented it. Run the same command again then.

When nothing is saved under the key, it says which names the workflow's saved entries use:

```text
Nothing in 'support' is saved under this key. Its saved entries use: offers customer_email. Keys are compared exactly, capitals included. Nothing was deleted.
```

**Exit code:** 0, also when nothing matched. 1 if the store could not be read or written, or for one of:

```text
No key was given on standard input: one part per line, as name=value. Nothing was deleted.
Line 1 is not name=value. Nothing was deleted.
Line 1: what is before = is not a name (letters, digits and underscores, starting with a letter). Nothing was deleted.
Line 2 gives a name that an earlier line gave. Nothing was deleted.
Line 1 has no value after =. Nothing was deleted.
--memory takes a memory's name (letters, digits and underscores, starting with a letter). Nothing was deleted.
This command takes a workflow, --memory and --force. The key is read from standard input, never from an argument: a terminal keeps its history. Nothing was deleted.
```

## `purge`

```text
realm memory purge --expired [--workflow <id>] [--force]
realm memory purge --older-than <duration> --workflow <id> [--force]
```

Deletes saved entries. A deleted entry cannot be brought back. Give `--expired` or `--older-than`, not both.

| Flag                      | What it does                                                                                                          |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `--expired`               | Selects every entry past its keep time.                                                                               |
| `--older-than <duration>` | Selects the entries at least this old, also those still inside their keep time. A number with `d`, `h` or `m`: `90d`. |
| `--workflow <id>`         | Only this workflow's entries. Required with `--older-than`, which overrides the keep time the workflow asked for.     |
| `--force`                 | Deletes. Without it, `purge` says what it would delete.                                                               |

`--workflow` refuses a value that starts with `-`, except a lone `-`; write `--option=value` for one.

```bash
realm memory purge --older-than 90d --workflow support
```

```text
Would delete 4 entries older than 90 days: support · offers 4, 2 of them still inside their keep time. Nothing was deleted; add --force to delete.
```

With `--force` it says what it deleted:

```text
Deleted 4 entries older than 90 days: support · offers 4, 2 of them still inside their keep time.
```

**What stays.** The runs that saved the entries are not deleted, and each still holds the key and the value it saved: delete those with [`realm run purge`](realm-run-acting.md#purge). Copies in backups made before the purge are not touched.

**Importing an old run.** When `--older-than --force` has deleted from a memory, a later import of an exported run does not bring back an entry of that memory from before the cut-off. An entry past its keep time is never imported.

**The text on disk.** With `--force`, `purge` returns the store's free pages and resets its log, so the deleted text is in neither `realm.db` nor `realm.db-wal`. Another process that is using the store at that moment can prevent it. Then one or both of these lines follow:

```text
realm.db's free pages were not all returned: another process was using the store. Deleted text may stay readable in realm.db. Run the same command again to return them.
realm.db's log was not reset: another process was using it. Deleted text may stay readable in realm.db-wal. Run the same command again to clear it.
```

Run the same command again when that process is done, until neither line appears. It clears the text also when it has nothing left to delete.

A large purge deletes in batches, so runs can go on saving meanwhile. If it stops halfway, what it deleted stays deleted, and running it again deletes the rest.

When there is nothing to delete, it says so, for example `No saved entry is past its keep time. Nothing to delete.`, or `Workflow 'support' has no saved memory. Nothing to delete.`

**Exit code:** 0, also when there was nothing to delete. 1 if it could not delete every entry it selected, or for one of:

```text
Give one of --expired (entries past their keep time) or --older-than <duration> --workflow <id> (that workflow's entries at least that old). Nothing was deleted.
--older-than needs --workflow <id>: it deletes entries their workflow asked to keep longer.
Invalid duration 'ninety'. Use format: <number>(d|h|m), e.g. 30d, 6h, 10m
```

## See also

- [What a step remembers for later runs](../workflow/step-fields.md#what-a-step-remembers-for-later-runs) covers `remember` and `keep_days`.
- [Operate runs](../../guides/operate-runs.md#clear-what-workflows-have-saved) has a nightly clean-up.
- [`realm run`: commands that act](realm-run-acting.md#purge) covers `realm run purge`.
