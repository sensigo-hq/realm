# `realm trust`

<!-- description: Reference for realm trust, which records a person's yes or no to using a project's .env wherever Realm is started, prints the answers given, and takes one back. -->

`realm trust` says whether Realm may use a project's `.env` when it isn't started in that folder. This page was added after version 0.51.0.

Your shop is in `/srv/shop`, and `/srv/shop/.env` has the bank's address and key. You start a refund from your home folder. Realm finds the file, but whoever wrote a file isn't always you, so it waits for your yes. You give it once:

```bash
realm trust /srv/shop
```

```text
/srv/shop/.env: PAY_URL, PAY_KEY
Use it for the workflows in that folder and below, wherever you start them? (y/N) y
Recorded. To take it back: realm trust --forget /srv/shop
```

It shows the names in the file, never a value. Any answer but `y` or `yes` counts as no. A no is kept too: Realm then doesn't ask about that folder again. Which files belong to a project, and what is never taken from one, is in [Environment and files](../environment-and-files.md#the-env-file-in-the-current-folder).

| Command                         | What it does                                                                                                              |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `realm trust <folders...>`      | Asks once about the `.env` of each folder named.                                                                          |
| `realm trust --list`            | Prints the folders with an answer, the answer and its date. `(no .env there now)` follows a folder whose file is gone.    |
| `realm trust --forget <folder>` | Takes the answer back. The file then counts only when Realm is started in its folder, and at a terminal Realm asks again. |

- **An answer counts at once,** also for a `realm mcp` or `realm serve` that is running: from the next call that starts or goes on with a run. A step that is running ends with the settings it began with. An edited `.env` counts when the server is started again.
- **The yes is for the folder, not for what the file says today.** Edit the file, and the yes stays. It covers the workflows in that folder and below it.
- **Only a person at a terminal can answer.** Without one the command stops with `Error: a person answers this, in a terminal. Nothing was recorded.` An assistant that may use your terminal could still type it.
- **The same question comes by itself** when you start a workflow at a terminal from another folder: with `realm agent`, `realm listen`, `realm workflow run`, `realm run advance` and `realm run respond`.
- The answers are in `trusted-folders.json` in the Realm home, for your account only. When Realm can't read that file, it says so, no `.env` has a yes, and `realm trust` asks you to move the file away.

**Exit code:** 0, also after a no. 1 when a folder has no `.env`, when there is no terminal, when no answer exists for `--forget`, or when the answers can't be read. 130 after Ctrl+C at the question: nothing is recorded.
