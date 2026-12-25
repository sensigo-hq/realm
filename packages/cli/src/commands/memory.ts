// memory.ts — `realm memory list` and `realm memory purge` (gap 3): what each workflow has saved for its
// later runs, and deleting what is past its keep time or older than an age. The counting and the deleting
// are the home's (`home-memory.ts` of the store package); this file checks the flags and says the words.
//
// Neither prints a key's text, its hash or a saved value: a key is often a customer's email address.
// `purge` is a dry run unless `--force`, as `realm run purge` is. `--older-than` needs `--workflow`: it
// overrides the keep time a workflow's author chose, so it never reaches another workflow's entries.
import { Command } from 'commander';
import type {
  MemoryPurgeCount,
  MemoryPurgeReport,
  MemoryPurgeRule,
  MemorySummary,
} from '@sensigo/realm-store-sqlite';
import { openCliHome, type CliHome } from '../lib/home.js';
import { parseDuration } from '../lib/parse-duration.js';
import { vacuumReason } from './purge.js';

export const entriesOf = (n: number): string => `${n} ${n === 1 ? 'entry' : 'entries'}`;
const nameOf = (m: { workflow_id: string; memory: string }): string =>
  `${m.workflow_id} · ${m.memory}`;

/** A memory's key part names: `customer_email, or customer_email + order_id`. */
export const keyNames = (m: MemorySummary): string =>
  m.key_parts.map((names) => names.join(' + ')).join(', or ');

/** The lines `realm memory list` prints for one memory. */
export function memoryLines(m: MemorySummary): string[] {
  const held = m.held === 0 ? '' : `, ${m.held} held for ${m.held === 1 ? 'a run' : 'runs'}`;
  // A held key with nothing saved yet: a reservation keeps no key part names, and there are no times.
  if (m.oldest === undefined || m.newest === undefined) return [nameOf(m), `  no entries${held}`];
  const past =
    m.expired === 0
      ? 'none past their keep time'
      : `${m.expired} past ${m.expired === 1 ? 'its' : 'their'} keep time`;
  return [
    `${nameOf(m)} (key: ${keyNames(m)})`,
    `  ${entriesOf(m.entries)} under ${m.keys} ${m.keys === 1 ? 'key' : 'different keys'}, ${past}${held}` +
      ` · oldest ${m.oldest.slice(0, 10)}, newest ${m.newest.slice(0, 10)}`,
  ];
}

/** `90d` as a person says it: `90 days`. */
function ageWords(duration: string): string {
  const units: Record<string, string> = { d: 'day', h: 'hour', m: 'minute' };
  const n = Number(duration.slice(0, -1));
  return `${n} ${units[duration.slice(-1)]!}${n === 1 ? '' : 's'}`;
}

/** Which entries: `1 entry past its keep time`, `4 entries older than 90 days`. */
function selectionWords(n: number, age: string | undefined): string {
  if (age !== undefined) return `${entriesOf(n)} older than ${ageWords(age)}`;
  return `${entriesOf(n)} past ${n === 1 ? 'its' : 'their'} keep time`;
}

/** `support · offers 4, 2 of them still inside their keep time; support · routes 1`. */
function countWords(counts: readonly MemoryPurgeCount[]): string {
  return counts
    .map((c) => {
      const kept = c.within_keep_time;
      const inside =
        kept === 0
          ? ''
          : c.entries === 1
            ? ', still inside its keep time'
            : `, ${kept} of them still inside ${kept === 1 ? 'its' : 'their'} keep time`;
      return `${nameOf(c)} ${c.entries}${inside}`;
    })
    .join('; ');
}

const total = (counts: readonly MemoryPurgeCount[]): number =>
  counts.reduce((sum, c) => sum + c.entries, 0);

/** The free pages were not all returned. A forced purge returns them also when it deletes nothing. */
const pagesNotReturnedLine = (reason: string): string =>
  `realm.db's free pages were not all returned: ${reason}. ` +
  'Deleted text may stay readable in realm.db. Run the same command again to return them.';

/** The log was not reset. A forced purge resets it also when it deletes nothing. */
const logNotResetLine = (reason = 'another process was using it'): string =>
  `realm.db's log was not reset: ${reason}. ` +
  'Deleted text may stay readable in realm.db-wal. Run the same command again to clear it.';

/** What a forced purge or forget says when the free pages or the log could not be put right. */
export function printStoreFile({
  vacuum,
  checkpoint,
}: Pick<MemoryPurgeReport, 'vacuum' | 'checkpoint'>): void {
  if (vacuum?.error !== undefined) console.log(pagesNotReturnedLine(vacuumReason(vacuum.error)));
  if (checkpoint === undefined) return;
  if ('error' in checkpoint) console.log(logNotResetLine(vacuumReason(checkpoint.error)));
  else if (checkpoint.busy !== 0) console.log(logNotResetLine());
}

/** Why there is nothing to delete: the named workflow saved nothing, or nothing it saved is selected. */
async function nothingLine(home: CliHome, rule: MemoryPurgeRule, age?: string): Promise<string> {
  const { workflow_id: id } = rule;
  if (
    id !== undefined &&
    !(await home.listMemory()).some((m) => m.workflow_id === id && m.entries > 0)
  ) {
    return `Workflow '${id}' has no saved memory. Nothing to delete.`;
  }
  const whose = id === undefined ? 'No saved entry' : `No entry workflow '${id}' saved`;
  return `${whose} is ${age === undefined ? 'past its keep time' : `older than ${ageWords(age)}`}. Nothing to delete.`;
}

interface PurgeFlags {
  readonly expired?: boolean;
  readonly olderThan?: string;
  readonly workflow?: string;
  readonly force?: boolean;
}

/** The rule the flags name; throws the refusal's words when they name none. */
function ruleOf(flags: PurgeFlags): MemoryPurgeRule {
  const { expired, olderThan, workflow } = flags;
  if ((expired === true) === (olderThan !== undefined)) {
    throw new Error(
      `Give ${olderThan === undefined ? 'one of' : 'only one of'} --expired (entries past their keep time) ` +
        "or --older-than <duration> --workflow <id> (that workflow's entries at least that old). Nothing was deleted.",
    );
  }
  if (olderThan === undefined) {
    return { kind: 'expired', ...(workflow === undefined ? {} : { workflow_id: workflow }) };
  }
  if (workflow === undefined) {
    throw new Error(
      '--older-than needs --workflow <id>: it deletes entries their workflow asked to keep longer.',
    );
  }
  return { kind: 'older_than', workflow_id: workflow, ms: parseDuration(olderThan) };
}

/** Runs `realm memory purge`: every line printed, the exit code returned. */
async function memoryPurge(flags: PurgeFlags): Promise<0 | 1> {
  const rule = ruleOf(flags);
  const age = flags.olderThan;
  const home = await openCliHome();
  if (flags.force !== true) {
    const counts = await home.previewMemoryPurge(rule);
    const n = total(counts);
    console.log(
      n === 0
        ? await nothingLine(home, rule, age)
        : `Would delete ${selectionWords(n, age)}: ${countWords(counts)}. Nothing was deleted; add --force to delete.`,
    );
    return 0;
  }
  const report = await home.purgeMemory(rule);
  const { deleted, stopped } = report;
  const n = total(deleted);
  if (n > 0) console.log(`Deleted ${selectionWords(n, age)}: ${countWords(deleted)}.`);
  else if (stopped === undefined) console.log(await nothingLine(home, rule, age));
  printStoreFile(report);
  if (stopped === undefined) return 0;
  // The store's message says that nothing was written: true of the rest, not of the batches before it.
  const why = stopped.error instanceof Error ? stopped.error.message : String(stopped.error);
  console.error(n > 0 ? `The rest was not deleted: ${why}` : why);
  return 1;
}

/** Runs a command's work: a failure is its message and exit code 1. */
export async function run(work: () => Promise<0 | 1>): Promise<void> {
  let code: 0 | 1;
  try {
    code = await work();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    code = 1;
  }
  if (code !== 0) process.exit(1);
}

export const memoryListCommand = new Command('list')
  .description('Show how much each workflow has saved for its later runs, never a key or a value')
  .action(() =>
    run(async () => {
      const memories = await (await openCliHome()).listMemory();
      if (memories.length === 0) console.log('No workflow has saved memory.');
      for (const m of memories) console.log(memoryLines(m).join('\n'));
      return 0;
    }),
  );

export const memoryPurgeCommand = new Command('purge')
  .description(
    'Permanently delete saved entries past their keep time, or older than an age in one workflow (IRREVERSIBLE — dry-run by default)',
  )
  .option('--expired', 'Delete entries whose keep time has ended')
  .option(
    '--older-than <duration>',
    'Delete entries at least this old, whatever their keep time (e.g. 90d, 6h, 10m); needs --workflow',
  )
  .option('--workflow <id>', 'Only entries this workflow saved')
  .option('--force', 'Actually delete (without this, purge only reports what WOULD be deleted)')
  .action((flags: PurgeFlags) => run(() => memoryPurge(flags)));
