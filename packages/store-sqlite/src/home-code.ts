// home-code.ts — the runs whose project code Realm keeps a copy of, read without their history: what the
// owner of the copies needs to tell which ones a run can still use. Package-internal: `openRealmHome`'s
// handle carries it as `runsWithKeptCode`; the package's entry exports the type only.
import { runPhaseDerivationFingerprint, type RunPhase, type RunRecord } from '@sensigo/realm';
import type { RealmDb } from './connection.js';

/** One run that was started with a kept copy of its project's code. */
export interface RunWithKeptCode extends Pick<
  RunRecord,
  'id' | 'terminal_state' | 'finalizer_ledger'
> {
  /** The copy's name: the run's `project_code.hash`. */
  readonly code: string;
  /** The major version of Node the run goes on with: its `project_code.node`. */
  readonly node?: string;
  /** Absent when the phase was worked out by another version of Realm. */
  readonly run_phase?: RunPhase;
}

/** Each run as one JSON object, without the keys it has no value for. A record that is not valid JSON
 *  fails the read. */
const RUNS_WITH_KEPT_CODE = `SELECT json_patch('{}', json_object(
  'id', id,
  'code', json_extract(record, '$.project_code.hash'),
  'node', json_extract(record, '$.project_code.node'),
  'terminal_state', json(iif(terminal_state IS 1, 'true', 'false')),
  'run_phase', iif(phase_version = ?, run_phase, NULL),
  'finalizer_ledger', json_extract(record, '$.finalizer_ledger'))) AS run
FROM runs WHERE json_extract(record, '$.project_code.kept') IS 1`;

export function runsWithKeptCode(db: RealmDb): Promise<RunWithKeptCode[]> {
  return db.snapshot(
    (tx) =>
      tx
        .prepare(RUNS_WITH_KEPT_CODE)
        .all(runPhaseDerivationFingerprint())
        .map(({ run }) => JSON.parse(String(run)) as RunWithKeptCode),
    { takesReading: false },
  );
}
