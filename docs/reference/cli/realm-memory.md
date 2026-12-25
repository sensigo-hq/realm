# `realm memory`

<!-- description: Reference for realm memory list, which counts what each workflow has saved for its later runs, and realm memory purge, which deletes saved entries past their keep time, or older than an age in one workflow. -->

`realm memory` shows and clears what steps with [`remember`](../workflow/step-fields.md#what-a-step-remembers-for-later-runs) have saved in the Realm home. It has two subcommands, [`list`](#list) and [`purge`](#purge). This page was added after version 0.50.0.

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

The list never shows a key's text, such as a customer's email address, or a saved value. With nothing saved it prints `No workflow has saved memory.`

**Exit code:** 0. 1 if the store cannot be read.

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
