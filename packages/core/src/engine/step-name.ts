// step-name.ts — a renamed step (a `move_run` with `renamed`): the move writes the new name in the
// run's own row, and never in its history. A history entry keeps the name it was written under, and
// whoever reads history by step name reads it here, under the name the step has today.
import type { DriveFailureRecord, PendingGate, RunMove, RunRecord } from '../types/run-record.js';

type Counted = 'entries_before' | 'failures_before';

const movesWithRenames = (run: { readonly moves?: readonly RunMove[] | undefined }): RunMove[] =>
  Array.isArray(run.moves) ? run.moves.filter((move) => move?.renamed !== undefined) : [];

const renamedIn = ({ renamed = {} }: RunMove, name: string): string =>
  Object.hasOwn(renamed, name) ? renamed[name]! : name;

/** The one rule: the name today of what was written as number `place` under `name`. A move's pairs
 *  count only for what the run already held then, so a later step that takes an old name is itself. */
const nameToday = (moves: RunMove[], counted: Counted, place: number, name: string): string =>
  moves.reduce((now, move) => (place < (move[counted] ?? 0) ? renamedIn(move, now) : now), name);

/**
 * The run's history as it is read by step name: each entry's `step_id` is the name its step has today.
 * The stored entries themselves when no step of the run was renamed. Never write what it returns: an
 * entry keeps the name it was stored under. Added after version 0.51.0.
 * @public
 */
export function evidenceToday<E>(run: {
  readonly evidence: readonly E[];
  readonly moves?: readonly RunMove[] | undefined;
}): E[] {
  const moves = movesWithRenames(run);
  const evidence = run.evidence as E[];
  if (moves.length === 0 || !Array.isArray(evidence)) return evidence;
  return evidence.map((entry, place) => {
    const then = (entry as { step_id?: unknown } | null)?.step_id;
    if (typeof then !== 'string') return entry;
    const step_id = nameToday(moves, 'entries_before', place, then);
    return step_id === then ? entry : { ...entry, step_id };
  });
}

/** The run's drive failures, each `step` under the name it has today; as {@link evidenceToday}. */
export function driveFailuresToday(
  run: Pick<RunRecord, 'drive_failures' | 'moves'>,
): DriveFailureRecord[] {
  const { entries, total } = run.drive_failures ?? { entries: [], total: 0 };
  const moves = movesWithRenames(run);
  if (moves.length === 0 || !Array.isArray(entries)) return entries;
  // The oldest are dropped from the list, and `total` counts them.
  const first = total - entries.length;
  return entries.map((entry, i) =>
    typeof entry?.step === 'string'
      ? { ...entry, step: nameToday(moves, 'failures_before', first + i, entry.step) }
      : entry,
  );
}

/**
 * The step a caller means by `name`: an AI app that took a step before it was renamed still answers
 * under the old name. `name` itself when `definition`, the version the run is held to, has such a step.
 */
export function stepMeantBy(
  run: Pick<RunRecord, 'moves'>,
  definition: { readonly steps: Readonly<Record<string, unknown>> },
  name: string,
): string {
  if (Object.hasOwn(definition.steps, name)) return name;
  // The last rename of that name is the one meant, then what became of it.
  const meant = movesWithRenames(run).reduce(
    (now, move) => renamedIn(move, Object.hasOwn(move.renamed!, name) ? name : now),
    name,
  );
  return Object.hasOwn(definition.steps, meant) ? meant : name;
}

/**
 * Where the result of the question `gate` is kept on `run`, found by the question's id: the name its
 * step has there, or the step's name as given when the question has no result.
 */
export const settledStepOf = (
  run: RunRecord,
  gate: Pick<PendingGate, 'gate_id' | 'step_name'>,
): string =>
  Object.entries(run.settled ?? {}).find(([, entry]) => entry.token === gate.gate_id)?.[0] ??
  Object.entries(run.skip_details ?? {}).find(
    ([, why]) => 'gate_id' in why && why.gate_id === gate.gate_id,
  )?.[0] ??
  gate.step_name;

/** `run` with every step name of its own row renamed: the open question, claims, what is done and why. */
export function withStepsRenamed(run: RunRecord, renamed: Record<string, string>): RunRecord {
  const name = (step: string): string => renamedIn({ renamed } as RunMove, step);
  const keys = <T>(map: Record<string, T>): Record<string, T> =>
    Object.fromEntries(Object.entries(map).map(([step, value]) => [name(step), value]));
  const next: RunRecord = { ...run };
  for (const list of [
    'completed_steps',
    'in_progress_steps',
    'failed_steps',
    'skipped_steps',
    'defaulted_steps',
  ] as const) {
    if (run[list] !== undefined) next[list] = run[list].map(name);
  }
  if (run.claims) next.claims = keys(run.claims);
  if (run.capability_blocks) next.capability_blocks = keys(run.capability_blocks);
  if (run.validation_rejections) next.validation_rejections = keys(run.validation_rejections);
  if (run.settled) next.settled = keys(run.settled);
  if (run.finalizer_ledger) next.finalizer_ledger = keys(run.finalizer_ledger);
  if (run.skip_details) {
    next.skip_details = keys(run.skip_details);
    for (const [step, why] of Object.entries(next.skip_details)) {
      if (why.kind !== 'trigger_rule_unsatisfiable') continue;
      const blocking_deps = why.blocking_deps.map((one) => ({ ...one, dep: name(one.dep) }));
      next.skip_details[step] = { ...why, blocking_deps };
    }
  }
  if (run.pending_gate)
    next.pending_gate = { ...run.pending_gate, step_name: name(run.pending_gate.step_name) };
  if (run.sealed_by?.step !== undefined)
    next.sealed_by = { ...run.sealed_by, step: name(run.sealed_by.step) };
  if (run.aborted_at)
    next.aborted_at = { ...run.aborted_at, step_id: name(run.aborted_at.step_id) };
  return next;
}
