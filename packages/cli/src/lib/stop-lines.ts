// stop-lines.ts — what `realm workflow run` and `realm agent` say when a stop cuts a cleanup or an
// ordinary step of their own: the one composer of both commands (framework R13). Pure but for
// {@link registerFirstLine}, which asks the registry.
import {
  WorkflowError,
  deriveRunPhase,
  getWorkflowForRun,
  parseStamp,
  pendingCleanupWay,
  shellWord,
  type RunRecord,
  type WorkflowDefinition,
  type WorkflowRegistrar,
} from '@sensigo/realm';
import { CLI_COMMANDS, writerHost } from '../commands/ways-renderer.js';
import { RUN_PHASE_WORDS, writerCtx } from '../output/writer.js';
import { resumeLine } from './holder-render.js';

/**
 * What this program knows of itself at the moment of the stop. The record alone never says a step
 * was cut: a step another program holds is in flight too. `inCall`: it is inside an engine call (the
 * question timer's cleanup included). An ordinary step is its own when the claim's holder has its
 * channel; `realm agent` also names the step, the one its call said it started, since another
 * `realm agent` has the same channel.
 */
export type StopOwn =
  | { inCall: boolean; channel: 'run' }
  | { inCall: boolean; channel: 'agent'; step: string | undefined };
/**
 * The `First:` line (#742), for a run whose workflow the commands that finish it could not read: the
 * store has neither the version the run is on nor a registered one. `path` is the path the command was
 * given.
 */
export async function registerFirstLine(
  workflowStore: Pick<WorkflowRegistrar, 'get' | 'getVersion'>,
  run: RunRecord,
  path: string,
): Promise<string | undefined> {
  const missing = await getWorkflowForRun(workflowStore, run, {
    retryVerb: 'try again',
    verb: 'finish',
    terminalOk: true,
  }).then(
    () => false,
    (err: unknown) => err instanceof WorkflowError && err.code === 'STATE_WORKFLOW_NOT_FOUND',
  );
  return missing
    ? `  First:     ${writerCtx().cmd(`realm workflow register ${shellWord(path)}`)}`
    : undefined;
}

const RESUME_LINE = /^ {2}Resume:/m;

/** `ended` (a `resumeLine`) with `first` above its `Resume:` line, when it has one. */
export function beforeResume(ended: string, first: string | undefined): string {
  return first === undefined ? ended : ended.replace(RESUME_LINE, () => `${first}\n  Resume:`);
}

/**
 * The lines for a stop that cut this program's own cleanup or ordinary step, from the record as it
 * is now; `undefined` when the record shows nothing of this program's was cut.
 */
export function cutLines(
  record: RunRecord,
  at: Date,
  own: StopOwn,
  opts: { workflow: WorkflowDefinition; first: string | undefined; endingSaid: boolean },
): string | undefined {
  if (!own.inCall) return undefined;
  const inspect = `  Inspect:   ${CLI_COMMANDS.inspect({ verb: 'inspect', conditions: [], run_id: record.id }, undefined, writerHost())}`;
  const phase = writerCtx().word(deriveRunPhase(record), RUN_PHASE_WORDS);
  const first = opts.first !== undefined ? [opts.first] : [];
  const names = (steps: string[]): string => steps.map((s) => `'${s}'`).join(', ');

  if (record.terminal_state) {
    const way = pendingCleanupWay(record, at);
    if (way === undefined) return undefined;
    // "Was running" is only for the step whose lease is written.
    let running: { step: string; until: string } | undefined;
    for (const step of way.steps) {
      const until = record.finalizer_ledger?.[step]?.lease_deadline;
      if (until !== undefined && (parseStamp(until) ?? 0) > at.getTime()) {
        running = { step, until };
        break;
      }
    }
    const waiting = way.steps.filter((s) => s !== running?.step);
    const state =
      running === undefined
        ? `Cleanup not started: ${names(waiting)}.`
        : `Cleanup not finished: '${running.step}' was running and may have done part of its work.` +
          (waiting.length > 0 ? ` Not started: ${names(waiting)}.` : '');
    const ended = resumeLine(record, opts.workflow, writerCtx(), opts.endingSaid);
    const after = running !== undefined ? `after ${running.until}: ` : '';
    // `realm run resume` needs the workflow registered too.
    const resumes = ended !== undefined && RESUME_LINE.test(ended);
    return [
      `Stopped — detached from run '${record.id}' (phase: ${phase}). The run is saved.`,
      ...(ended !== undefined ? [beforeResume(ended, opts.first)] : []),
      `  ${state}`,
      ...(resumes ? [] : first),
      `  Clean up:  ${after}${writerCtx().cmd(way.command)}`,
      inspect,
    ].join('\n');
  }

  const step = record.in_progress_steps.find(
    (s) =>
      s !== record.pending_gate?.step_name &&
      (own.channel === 'run' || s === own.step) &&
      record.claims?.[s]?.holder?.channel === own.channel,
  );
  if (step === undefined) return undefined;
  const since = record.claims?.[step]?.since;
  const reclaim = CLI_COMMANDS.reclaim(
    {
      verb: 'reclaim',
      conditions: [],
      run_id: record.id,
      step,
      ...(since !== undefined ? { claimed_at: since } : {}),
    },
    undefined,
    writerHost(),
  );
  const advance = CLI_COMMANDS.advance(
    { verb: 'advance', conditions: [], run_id: record.id, owed: [] },
    undefined,
    writerHost(),
  );
  return [
    `Stopped — detached from run '${record.id}' at step '${step}' (phase: ${phase}). The run is saved.`,
    `  Cut off:   '${step}' was running and may have done part of its work. Realm keeps it marked as running until you free it.`,
    ...first,
    `  Free it:   ${reclaim}`,
    `  Then:      ${advance}`,
    inspect,
  ].join('\n');
}
