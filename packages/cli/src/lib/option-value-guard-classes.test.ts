// option-value-guard-classes.test.ts — issue #920, C-2: the completeness law. Every option of the
// command tree that takes a value is in EXACTLY ONE of two classes, so a new value-taking option
// cannot ship unclassified:
//   - GUARDED (production, `option-value-guard.ts`): takes any word without a check of its own; the
//     guard refuses a flag-like word typed after it;
//   - OWN_CHECK (here): already refuses such a word with its own message (31 by an `argParser`, 37 by
//     a check in the action).
// Rule for a new option: it already refuses → OWN_CHECK; otherwise → GUARDED. Prints only the
// (leaf, flag) pairs that break the law.
import { describe, expect, it } from 'vitest';
import type { Command } from 'commander';
import {
  callbackCommands,
  memoryCommands,
  workflowCommands,
  runCommands,
  dbCommands,
  storeTopLevelCommands,
  topLevelCommands,
} from '../commands-registry.js';
import { GUARDED_OPTIONS } from './option-value-guard.js';

type Pair = `${string} ${string}`;

/** The 66 that already refuse a flag-like word with their own message (do NOT guard). */
const OWN_CHECK: readonly Pair[] = [
  // by an argParser (31)
  'validate --provider',
  'register --provider',
  'watch --provider',
  'agent --provider',
  'agent --schema-retries',
  'agent --llm-timeout',
  'agent --prompt-cache',
  'agent --cache-diagnostics',
  'agent --bind',
  'agent --allow-vendor',
  'listen --provider',
  'listen --llm-timeout',
  'listen --prompt-cache',
  'listen --cache-diagnostics',
  'listen --body-timeout-ms',
  'listen --max-body-bytes',
  'listen --max-concurrent',
  // issues #944, #949: by `option-parsers.ts`, which refuses a word that starts with `-`
  'listen --port',
  'listen --host',
  'listen --dedup-store',
  'listen --log-level',
  'listen --sweep-expired-gates',
  'serve --port',
  'serve --host',
  // issue #960: by `option-parsers.ts` too
  'listen --shutdown-grace',
  'serve --shutdown-grace',
  // #960 U2: by `option-parsers.ts` too
  'listen --shutdown-drain',
  'serve --shutdown-drain',
  // R1.2: `--max-wait` by `option-parsers.ts`, `--max-waiting` by its own parser (digits only)
  'listen --max-wait',
  'listen --max-waiting',
  // callback K2a-2: `--keep-previous` by its own parser (a whole number of hours from 1 to 168)
  'key --keep-previous',
  // one of three words
  'agent --effort',
  'listen --effort',
  // in the action (37)
  'validate --registered',
  'validate --extensions-module',
  'validate --floor',
  'validate --ratio',
  'register --floor',
  'register --ratio',
  'watch --floor',
  'watch --ratio',
  'run --params',
  'run --params-from-run',
  'run --extensions-module',
  'test --fixtures',
  'test --extensions-module',
  'list --status',
  'list --older-than',
  'replay --with',
  'resume --from',
  'reclaim --older-than',
  'respond --gate',
  'respond --choice',
  'respond --extensions-module',
  'advance --extensions-module',
  'cleanup --older-than',
  'purge --older-than',
  'drain --void',
  'mcp --gate-answers',
  'mcp --form-wait-seconds',
  // Gap 2 (iv-b1): the failure-text judge refuses any word but shown or hidden
  'mcp --failure-text',
  // #616 R2: `realm db migrate --to` refuses a word that is not a schema version it knows
  'migrate --to',
  'serve --gate-answers',
  'serve --form-wait-seconds',
  'serve --failure-text',
  'agent --workflow',
  'agent --run-id',
  'agent --provider-module',
  'agent --extensions-module',
  // Gap 3: `realm memory forget --memory` takes a memory's name, which starts with a letter
  'forget --memory',
];

/** Every (leaf name, long flag) of an option that takes a value, with each command object it is on. */
function derived(): Map<Pair, Command[]> {
  const out = new Map<Pair, Command[]>();
  const seen = new Set<Command>();
  const visit = (command: Command): void => {
    if (seen.has(command)) return;
    seen.add(command);
    for (const option of command.options) {
      if (!(option.required || option.optional) || option.long === undefined) continue;
      const pair: Pair = `${command.name()} ${option.long}`;
      out.set(pair, [...(out.get(pair) ?? []), command]);
    }
    for (const sub of command.commands) visit(sub);
  };
  for (const list of [
    workflowCommands,
    runCommands,
    dbCommands,
    storeTopLevelCommands,
    topLevelCommands,
    callbackCommands,
    memoryCommands,
  ])
    for (const c of list) visit(c);
  return out;
}

describe('#920 C-2 — every value-taking option is classified exactly once', () => {
  it('1. the two tables and the command tree agree (37 + 70 = 107)', () => {
    // (a) red when a guarded row is deleted, an option is added to a command, or a row is in two
    // tables; (b) prints the unclassified, extra and duplicated (leaf, flag) pairs only.
    const tree = derived();
    const guarded: Pair[] = GUARDED_OPTIONS.map((g) => `${g.command} ${g.option}` as Pair);
    const tables = { guarded, ownCheck: [...OWN_CHECK] };
    const all = [...guarded, ...OWN_CHECK];
    const inTwo = [...new Set(all.filter((p, i) => all.indexOf(p) !== i))];
    const unclassified = [...tree.keys()].filter((p) => !all.includes(p));
    const notInTree = all.filter((p) => !tree.has(p));
    // The tables are keyed by (leaf name, long flag): two command objects that share both would get
    // one class for two options, so the law refuses that too.
    const shared = [...tree.entries()]
      .filter(([, commands]) => commands.length > 1)
      .map(([p]) => p);
    expect(
      {
        counts: Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length])),
        tree: tree.size,
        inTwo,
        unclassified,
        notInTree,
        shared,
      },
      JSON.stringify({ inTwo, unclassified, notInTree, shared }),
    ).toEqual({
      // The filter-mask fix, PR 2: `realm db check --project` is guarded (26, 87). #616 R2:
      // `realm db migrate --to` checks its own value (62, 88). #922 P1b: `realm run reclaim
      // --claimed-at` is guarded (27, 89). Callback K2a-2: `realm callback key --host` is guarded and
      // its `--keep-previous` checks its own value (28, 63, 91). Callback C2c: `realm listen
      // --callback-allow` and `--callback-allow-private` are guarded, each word of the array judged
      // (30, 63, 93). Gap 2 (iv-b1): `realm mcp` and `realm serve --failure-text` check their own
      // value (66, 96). `realm run move` adds four guarded ones (34, 100).
      // `realm trust --forget` and the hidden `realm agent --started-in` are guarded (37, 107).
      counts: { guarded: 37, ownCheck: 70 },
      tree: 107,
      inTwo: [],
      unclassified: [],
      notInTree: [],
      // Gap 3: `realm run purge` and `realm memory purge`. Both options are of one class in both:
      // `--older-than` goes through `parseDuration`, and `--workflow` takes any word, so it is guarded.
      shared: ['purge --older-than', 'purge --workflow'],
    });
  });
});
