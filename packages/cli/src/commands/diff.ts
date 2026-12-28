// diff command — compares the evidence chains of two runs side by side.
import { isDeepStrictEqual } from 'node:util';
import chalk from 'chalk';
import { Command } from 'commander';
import {
  codeDefinitionFor,
  codeSourceOf,
  codeSourcePhrase,
  compareCodeSources,
  extensionLockfileDiffers,
  lastExecutionIdentity,
  type CodeNotComparedReason,
  type CodeRead,
  type EvidenceSnapshot,
  type ReplayRecord,
  type RunRecord,
  type WorkflowDefinition,
  evidenceToday,
} from '@sensigo/realm';
import { formatPrecondColumn } from './replay-format.js';
import {
  digestSpan,
  noteRunManifest,
  valuesShownFor,
  valuesShownLine,
  valuesWithheldFor,
  valuesWithheldLine,
  withholdUnlessAccepted,
} from '../output/writer.js';
import { recordedAnswer } from '../lib/holder-render.js';
import { openCliHome } from '../lib/home.js';

/** Returns true when the given ID is a replay ID (starts with "rpl_"). */
export function isReplayId(id: string): boolean {
  return id.startsWith('rpl_');
}

export interface ReplayDiffRow {
  step_id: string;
  /** Precondition column for replay A. */
  precond_a: string;
  /** Precondition column for replay B. */
  precond_b: string;
  /** Whether the two replay outcomes differ for this step. */
  differs: boolean;
}

/** Formats a single replay result for the diff column. */
function formatReplayColumn(
  result:
    | { preconditions_original: boolean; preconditions_replay: boolean; has_preconditions: boolean }
    | undefined,
): string {
  if (result === undefined) return 'missing';
  return formatPrecondColumn(
    result.preconditions_original,
    result.preconditions_replay,
    result.has_preconditions,
  );
}

/**
 * Compares step-level precondition results from two replay records.
 * @param recordA First replay record.
 * @param recordB Second replay record.
 */
export function diffReplays(recordA: ReplayRecord, recordB: ReplayRecord): ReplayDiffRow[] {
  const mapA = new Map(recordA.results.map((r) => [r.step_id, r]));
  const mapB = new Map(recordB.results.map((r) => [r.step_id, r]));

  const allSteps = new Set<string>();
  for (const r of recordA.results) allSteps.add(r.step_id);
  for (const r of recordB.results) allSteps.add(r.step_id);

  return Array.from(allSteps).map((stepId) => {
    const a = mapA.get(stepId);
    const b = mapB.get(stepId);
    const precond_a = formatReplayColumn(a);
    const precond_b = formatReplayColumn(b);
    return { step_id: stepId, precond_a, precond_b, differs: precond_a !== precond_b };
  });
}

export interface DiffStepRow {
  step_id: string;
  status_a: string;
  status_b: string;
  hash_a: string;
  hash_b: string;
  duration_a_ms: number;
  duration_b_ms: number;
  /** True when both runs have the step and its two outputs hold the same fields and values, the
   *  fields in any order (a list's items in the same order). */
  same_output: boolean;
  /** True when both runs have the same step status (including 'missing'). */
  same_status: boolean;
  /** True when both runs have the step and its two `error` fields are equal — the message a failed
   *  step's entry keeps, its output being `{}` (both absent counts as equal). */
  same_error: boolean;
  /** True when both runs have the step and its question ended the same way in both: the same kind
   *  of answer (answered, settled by the gate's expiry, ended by an `on_expiry: abort` expiry, or
   *  none) and the same choice. Who answered is not compared. */
  same_answer: boolean;
}

/** How a step's question ended, for the comparison: answered, settled by the gate's expiry (its
 *  default choice), ended by an `on_expiry: abort` expiry, or none (still open, or no question). */
interface StepAnswer {
  kind: 'answered' | 'settled_by_expiry' | 'ended_by_expiry' | 'none';
  choice?: string;
}

/** A step's answer, read through the CLI's one answer reader (`recordedAnswer`: the last answer of
 *  the step's view); with none, an abort expiry is read where `realm run inspect` reads it. */
function answerOf(run: RunRecord, stepId: string): StepAnswer {
  const view = recordedAnswer(run, stepId);
  if (view === undefined) {
    return {
      kind: run.skip_details?.[stepId]?.kind === 'gate_expired' ? 'ended_by_expiry' : 'none',
    };
  }
  const kind =
    view.answered_by.by === null && view.answered_by.absent_cause === 'settled_by_expiry'
      ? 'settled_by_expiry'
      : 'answered';
  return view.choice !== undefined ? { kind, choice: view.choice } : { kind };
}

/** The last snapshot per step that is not a gate's answer — what `diff` compares. */
function lastSnapshots(run: RunRecord): Map<string, EvidenceSnapshot> {
  const last = new Map<string, EvidenceSnapshot>();
  for (const snap of evidenceToday(run)) {
    if (snap.kind === 'gate_response') continue;
    last.set(snap.step_id, snap);
  }
  return last;
}

/**
 * Compares evidence chains of two runs, producing a row per unique step.
 * @param runA First run to compare.
 * @param runB Second run to compare.
 */
export function diffRuns(runA: RunRecord, runB: RunRecord): DiffStepRow[] {
  const lastA = lastSnapshots(runA);
  const lastB = lastSnapshots(runB);

  // Collect all unique step IDs, preserving appearance order from A then B.
  const allSteps = new Set<string>();
  for (const id of lastA.keys()) allSteps.add(id);
  for (const id of lastB.keys()) allSteps.add(id);

  return Array.from(allSteps).map((stepId) => {
    const snapA = lastA.get(stepId);
    const snapB = lastB.get(stepId);
    const statusA = snapA?.status ?? 'missing';
    const statusB = snapB?.status ?? 'missing';
    const answerA = answerOf(runA, stepId);
    const answerB = answerOf(runB, stepId);
    return {
      step_id: stepId,
      status_a: statusA,
      status_b: statusB,
      hash_a: snapA?.evidence_hash ?? '\u2014',
      hash_b: snapB?.evidence_hash ?? '\u2014',
      duration_a_ms: snapA?.duration_ms ?? 0,
      duration_b_ms: snapB?.duration_ms ?? 0,
      // The outputs themselves, not their hashes: the hash is of the output as recorded, field
      // order included, so the same output with its fields in another order hashes differently.
      same_output:
        snapA !== undefined &&
        snapB !== undefined &&
        isDeepStrictEqual(snapA.output_summary, snapB.output_summary),
      same_status: statusA === statusB,
      // A failed step's message is in its entry's `error`, its output `{}`: the outputs alone would
      // call two different failures the same.
      same_error: snapA !== undefined && snapB !== undefined && snapA.error === snapB.error,
      // A question's answer is in the entries its answers wrote, which the rows leave out: the
      // step's own entry holds the output it copied before the question was put.
      same_answer:
        snapA !== undefined &&
        snapB !== undefined &&
        answerA.kind === answerB.kind &&
        answerA.choice === answerB.choice,
    };
  });
}

/** Each step's last entry that some code could have made, read with the run's own workflow. */
function lastCodeReads(
  run: RunRecord,
  workflow: WorkflowDefinition | undefined,
): Map<string, CodeRead> {
  const definition = codeDefinitionFor(run, workflow);
  const reads = new Map<string, CodeRead>();
  for (const entry of evidenceToday(run)) {
    const read = codeSourceOf(entry, definition);
    if ('absent_cause' in read && read.absent_cause === 'not_a_code_entry') continue;
    reads.set(entry.step_id, read);
  }
  return reads;
}

/** A side's words: `codeSourcePhrase`'s, or, where it gives none, Realm's own code by name. */
function codeWords(read: CodeRead): string {
  const phrase = codeSourcePhrase(read);
  if (phrase !== undefined) return phrase;
  if (!('source' in read) || 'absent' in read.source) return 'not recorded';
  const { source } = read;
  return source.from.source === 'catalog'
    ? `Realm's catalog adapter '${source.from.use}'`
    : `Realm's own ${source.kind} '${source.name}'`;
}

/** A side's kind and name, for the line of two different handlers or adapters. */
function codeName(read: CodeRead): string {
  return 'source' in read && !('absent' in read.source)
    ? `${read.source.kind} '${read.source.name}'`
    : 'no code';
}

/** The words of one reason code was not compared, said of run A, of run B or of both. */
function notComparedWords(reason: CodeNotComparedReason, runs: 'A' | 'B' | 'A and B'): string {
  const both = runs === 'A and B';
  switch (reason) {
    case 'not_recorded':
      return `${both ? 'the records of runs A and B do' : `the record of run ${runs} does`} not say which code ran (Realm records it since 0.51.0).`;
    case 'unreadable':
      return `${both ? 'the records of runs A and B are' : `the record of run ${runs} is`} in a form this version of Realm cannot read.`;
    case 'files_unread':
      return both
        ? "the files of runs A's and B's code could not be read when they ran."
        : `the files of run ${runs}'s code could not be read when it ran.`;
  }
}

/** The line about the two runs' lockfiles, or none: a side that recorded none says nothing. */
function lockfileLine(runA: RunRecord, runB: RunRecord): string | undefined {
  const a = lastExecutionIdentity(runA.extension_identity)?.lockfile;
  const b = lastExecutionIdentity(runB.extension_identity)?.lockfile;
  if (a === undefined || b === undefined) return undefined;
  const unread = (lockfile: typeof a): boolean =>
    'absent' in lockfile && lockfile.absent === 'unreadable';
  if (unread(a) || unread(b)) {
    const runs = unread(a) && unread(b) ? 'runs A and B' : `run ${unread(a) ? 'A' : 'B'}`;
    return `The project's lockfile was not compared: it could not be read for ${runs}.`;
  }
  return extensionLockfileDiffers(a, b)
    ? "The project's lockfile differs between A and B, so its packages may differ."
    : undefined;
}

/**
 * #828 unit 3c: the lines under the table about the code of the steps both runs have, in the table's
 * order, then the lockfile, then what was not compared. None when nothing is to be said.
 */
export function codeLines(
  stepIds: readonly string[],
  runA: RunRecord,
  workflowA: WorkflowDefinition | undefined,
  runB: RunRecord,
  workflowB: WorkflowDefinition | undefined,
): string[] {
  const readsA = lastCodeReads(runA, workflowA);
  const readsB = lastCodeReads(runB, workflowB);
  const lines: string[] = [];
  const skipped = new Map<
    string,
    { reason: CodeNotComparedReason; runs: 'A' | 'B' | 'A and B'; steps: string[] }
  >();
  for (const step of stepIds) {
    const a = readsA.get(step);
    const b = readsB.get(step);
    if (a === undefined || b === undefined) continue;
    const compared = compareCodeSources(a, b);
    if (compared.kind === 'different') {
      lines.push(
        compared.renamed
          ? `Step '${step}' ran different code: ${codeName(a)} in A, ${codeName(b)} in B.`
          : `Step '${step}' ran different code.`,
        `  A: ${codeWords(a)}`,
        `  B: ${codeWords(b)}`,
      );
    } else if (compared.kind === 'folder_differs') {
      lines.push(
        `Step '${step}' ran the same module (entry file sha256 ${compared.entry_hash.slice(0, 12)}), but another file in its folder differs.`,
      );
    } else if (compared.kind === 'not_compared') {
      const runs = compared.a && compared.b ? 'A and B' : compared.a ? 'A' : 'B';
      const key = `${compared.reason}|${runs}`;
      const group = skipped.get(key) ?? { reason: compared.reason, runs, steps: [] };
      group.steps.push(step);
      skipped.set(key, group);
    }
  }
  const lockfile = lockfileLine(runA, runB);
  if (lockfile !== undefined) lines.push(lockfile);
  for (const { reason, runs, steps } of skipped.values()) {
    lines.push(
      `Code not compared for ${steps.map((s) => `'${s}'`).join(', ')}: ${notComparedWords(reason, runs)}`,
    );
  }
  return lines;
}

/** Applies chalk coloring to a status value in a diff row. */
function colorDiffStatus(status: string): string {
  if (status === 'error' || status === 'missing') return chalk.red(status);
  return status;
}

/** Returns the comparison symbol between A and B columns. Exported for its cells only. */
export function diffSymbol(row: DiffStepRow): string {
  if (row.status_a === 'missing' || row.status_b === 'missing') return ' ';
  if (row.same_output && row.same_status && row.same_error && row.same_answer) return '=';
  return chalk.yellow('\u2260');
}

/** #729 PR-3 correction 4 (I-9, I-9b): an output's hash prefix — its shape where the output would be
 *  one, or where the law hid anything inside the output (`source`); the em-dash of a missing step as
 *  it is. */
function hashCell(hash: string, source: unknown): string {
  return hash === '\u2014' ? hash : digestSpan(hash.slice(0, 8), source);
}

/** Formats Δ ms: signed difference if both steps exist, em-dash otherwise. */
function formatDelta(row: DiffStepRow): string {
  if (row.status_a === 'missing' || row.status_b === 'missing') return '\u2014';
  const delta = row.duration_b_ms - row.duration_a_ms;
  if (delta === 0) return '0';
  return delta > 0 ? `+${delta}` : String(delta);
}

export const diffCommand = new Command('diff')
  .argument('<run-id-a>', 'First run or replay ID')
  .argument('<run-id-b>', 'Second run or replay ID')
  .description('Compare evidence chains of two runs side by side')
  .option(
    '--accept-partial-disclosure',
    "Print the outputs' hashes even when Realm cannot read every declared secret of a run (masked with what is known)",
  )
  .action(async (runIdA: string, runIdB: string, opts: { acceptPartialDisclosure?: boolean }) => {
    if (isReplayId(runIdA) !== isReplayId(runIdB)) {
      console.error(
        'Error: cannot diff a run against a replay. Provide two run IDs or two replay IDs.',
      );
      process.exit(1);
    }

    // #616 PR-2a (iii): the one door, opened once, before the branch that reads replays or runs; the
    // registry is built on its first use.
    const home = await openCliHome();
    if (isReplayId(runIdA) && isReplayId(runIdB)) {
      const replayStore = home.replayStore;

      let recordA: ReplayRecord;
      let recordB: ReplayRecord;
      try {
        recordA = await replayStore.get(runIdA);
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
      try {
        recordB = await replayStore.get(runIdB);
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }

      const rows = diffReplays(recordA, recordB);

      console.log(`Replay diff: ${runIdA}  vs  ${runIdB}`);
      console.log(`Origin runs: ${recordA.origin_run_id}  vs  ${recordB.origin_run_id}`);
      if (recordA.overrides.length === 0) {
        console.log('Overrides A: (none)');
      } else {
        for (const ov of recordA.overrides) console.log(`Overrides A: ${ov}`);
      }
      if (recordB.overrides.length === 0) {
        console.log('Overrides B: (none)');
      } else {
        for (const ov of recordB.overrides) console.log(`Overrides B: ${ov}`);
      }
      console.log('');

      const col1 = 22;
      const col2 = 38;
      const sep1 = '\u2500'.repeat(col1 - 1);
      const sep2 = '\u2500'.repeat(col2 - 1);
      console.log(
        `${'Step'.padEnd(col1)} ${'Replay A'.padEnd(col2)} ${'Replay B'.padEnd(col2)} Diff?`,
      );
      console.log(`${sep1}  ${sep2}  ${sep2}  ${'\u2500'.repeat(5)}`);

      for (const row of rows) {
        const diffCol = row.differs ? chalk.yellow('\u2260') : '=';
        console.log(
          `${row.step_id.padEnd(col1)} ${row.precond_a.padEnd(col2)} ${row.precond_b.padEnd(col2)} ${diffCol}`,
        );
      }
      return;
    }

    const store = home.runStore;

    let runA: RunRecord;
    let runB: RunRecord;
    try {
      runA = (await store.get(runIdA)).record;
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
    try {
      runB = (await store.get(runIdB)).record;
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }

    if (runA.workflow_id !== runB.workflow_id) {
      console.warn(
        `Warning: runs are from different workflows (${runA.workflow_id} vs ${runB.workflow_id})`,
      );
    }

    // #729 PR-3 correction 4 (I-9): the read-command rule — each run's manifest read as `inspect`
    // reads it, each standing noted under its own run (two runs may name one manifest path), so an
    // output's hash is withheld with the output under a failed or changed manifest unless the flag
    // is given. `=`/`≠` is a fact and prints whole.
    const { getWorkflowForRun } = await import('@sensigo/realm');
    const workflowStore = home.workflowStore;
    const workflows: Array<WorkflowDefinition | undefined> = [];
    for (const run of [runA, runB]) {
      const definition = await getWorkflowForRun(workflowStore, run, {
        retryVerb: 'diff again',
        verb: 'diff',
        terminalOk: true,
      }).catch(() => undefined);
      workflows.push(definition);
      await noteRunManifest(definition, run, `run ${run.id}`);
    }
    withholdUnlessAccepted(opts.acceptPartialDisclosure === true);
    const withheld = valuesWithheldFor();
    const shown = valuesShownFor();
    if (withheld !== undefined) console.log(valuesWithheldLine(withheld));
    else if (shown !== undefined) console.log(valuesShownLine(shown));

    const rows = diffRuns(runA, runB);
    // I-9b: each hash column asks the law about its own run's output.
    const outputA = lastSnapshots(runA);
    const outputB = lastSnapshots(runB);

    console.log(`Diff: ${runIdA}  vs  ${runIdB}`);
    console.log(`Workflow: ${runA.workflow_id}`);
    console.log('');

    const col1 = 22;
    const col2 = 10;
    const col3 = 10;
    // #729 PR-3 correction 5 (J-6): the hash columns take the longer of the hex and a shaped cell
    // (`‹string, 8 characters›`), so a shaped hash never pushes the columns after it.
    const hashes = rows.map((row) => ({
      a: hashCell(row.hash_a, outputA.get(row.step_id)?.output_summary),
      b: hashCell(row.hash_b, outputB.get(row.step_id)?.output_summary),
    }));
    const colHash = Math.max(col2, ...hashes.flatMap((h) => [h.a.length + 2, h.b.length + 2]));
    const sep1 = '\u2500'.repeat(col1 - 1);
    const sep2 = '\u2500'.repeat(col2 - 1);
    const sep3 = '\u2500'.repeat(col3 - 1);
    const sepHash = '\u2500'.repeat(colHash - 1);

    console.log(
      `${'Step'.padEnd(col1)} ${'A status'.padEnd(col2 + 2)} ${'B status'.padEnd(col2)} ${'A hash'.padEnd(colHash)} ${'B hash'.padEnd(colHash)} ${'\u0394 ms'}`,
    );
    console.log(`${sep1}  ${sep2}  ${sep2}  ${sepHash}  ${sepHash}  ${sep3}`);

    rows.forEach((row, i) => {
      const sym = diffSymbol(row);
      const statusA = colorDiffStatus(row.status_a).padEnd(col2);
      const statusB = colorDiffStatus(row.status_b).padEnd(col2);
      const hashA = hashes[i]!.a.padEnd(colHash);
      const hashB = hashes[i]!.b.padEnd(colHash);
      const delta = formatDelta(row);
      console.log(
        `${row.step_id.padEnd(col1)} ${statusA} ${sym} ${statusB} ${hashA} ${hashB} ${delta}`,
      );
    });
    // #828 unit 3c: which code the two runs ran, where it can be said.
    const code = codeLines(
      rows.map((row) => row.step_id),
      runA,
      workflows[0],
      runB,
      workflows[1],
    );
    if (code.length > 0) console.log(['', ...code].join('\n'));
  });
