// home-code.ts — the runs whose project code, or listed files, Realm keeps a copy of, read without their history: what the
// owner of the copies needs to tell which ones a run can still use. Package-internal: `openRealmHome`'s
// handle carries it as `runsWithKeptCode`; the package's entry exports the type only.
import { runPhaseDerivationFingerprint, type RunPhase, type RunRecord } from '@sensigo/realm';
import type { RealmDb } from './connection.js';

/** One run that goes on with kept copies: of its project's code, or of files its workflow lists. */
export interface RunWithKeptCode extends Pick<
  RunRecord,
  'id' | 'terminal_state' | 'finalizer_ledger'
> {
  /** The copy's name: the run's `project_code.hash`. Absent when its code is not kept. */
  readonly code?: string;
  /** The major version of Node the run goes on with: its `project_code.node`. */
  readonly node?: string;
  /** The names of the copies of listed files that the run goes by: `kept` in `workflow_context_snapshots`
   *  and `workflow_context_added`. */
  readonly files?: readonly string[];
  /** Absent when the phase was worked out by another version of Realm. */
  readonly run_phase?: RunPhase;
}

/** Each run as one JSON object, without the keys it has no value for. A record that is not valid JSON
 *  fails the read. */
const RUNS_WITH_KEPT_CODE = `WITH listed AS (
  SELECT run_id, key, value ->> '$.kept' AS kept FROM (
    SELECT run_id, e.key, e.value FROM run_blobs, json_each(run_blobs.value) AS e
    WHERE name = 'workflow_context_snapshots' AND instr(run_blobs.value, '"kept"') > 0
      AND NOT EXISTS (SELECT 1 FROM runs, json_each(record, '$.workflow_context_added') AS a
        WHERE runs.id = run_id AND a.key = e.key)
    UNION ALL SELECT runs.id, e.key, e.value FROM runs, json_each(record, '$.workflow_context_added') AS e)
  WHERE value ->> '$.kept' IS NOT NULL),
kept AS (SELECT run_id, json_group_array(kept) AS files FROM listed GROUP BY run_id)
SELECT json_patch('{}', json_object(
  'id', id,
  'code', iif(json_extract(record, '$.project_code.kept') IS 1,
    json_extract(record, '$.project_code.hash'), NULL),
  'files', json(files),
  'node', json_extract(record, '$.project_code.node'),
  'terminal_state', json(iif(terminal_state IS 1, 'true', 'false')),
  'run_phase', iif(phase_version = ?, run_phase, NULL),
  'finalizer_ledger', json_extract(record, '$.finalizer_ledger'))) AS run
FROM runs LEFT JOIN kept ON run_id = id
WHERE json_extract(record, '$.project_code.kept') IS 1 OR files IS NOT NULL`;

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
