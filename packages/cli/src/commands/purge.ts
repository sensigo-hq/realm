// purge command — the operator-invoked, IRREVERSIBLE run-deletion primitive (issue #107).
//
// Deletes a terminal/abandoned run and everything stored for it (the run's rows, its trace lines and
// seals, its failed attempts) through the home's purge: each store's own code deletes its own rows.
// Dry-run by default; `--force` to actually delete (a single <id> ALSO requires `--force` — naming
// a run is selection, not consent).
//
// Non-negotiable invariants (do not weaken): terminal-only (never a non-terminal or `gate_waiting`
// run — issue #279, increment 2, PR-C: keyed on the DERIVED phase, never the persisted one, so a
// grandfathered terminal run carrying a stale/leftover `pending_gate` is correctly recognized as
// terminal rather than permanently refused as "still gate_waiting"). Claim posture (issue #107
// correction) is mode-aware: a `healthy` (future-deadline) claim is
// NEVER purged, in either mode — there is no override, because a live runner is provably still
// working it. A `claim_unknown_age` (null-deadline) claim is skipped+warned in BATCH mode (a cron sweep cannot prove
// the runner is dead and must not guess), but IS purgeable via an explicit single-id
// `realm run purge <id> --force` — the operator named this exact run, a deliberate judgment call
// `reclaim`'s own batch mode also refuses to make automatically. A `claim_stale` (past-deadline)
// claim, or no in-progress claim at all, is purgeable in both modes.
//
// issue #558 PR-C: abandoning releases every claim — BOTH verbs (`realm run abandon` /
// `abandon_run` via core's `abandonRun`, and `realm run cleanup`'s sweep) now write
// `in_progress_steps: []` + `claims: {}` with the seal. So a healthy/`claim_unknown_age` claim on a
// TERMINAL run can now come only from a seal that is NOT an abandon (a `failed`/`completed` run
// whose runner died mid-claim); the mode-aware rule above stands for exactly those. The brake on
// purging a just-abandoned run is `--older-than`, never a fossil claim.
import { readdir } from 'node:fs/promises';
import { Command } from 'commander';
import type {
  RunRecord,
  RunStore,
  PerRunArtifactStore,
  RunScopedFencePredicate,
  WorkflowRegistrar,
} from '@sensigo/realm';
import {
  CALLBACK_DELIVERY_WINDOW_SECONDS,
  CALLBACK_PURGE_GRACE_SECONDS,
  isPastDeadline,
  parseStamp,
  readInstant,
  type ArtifactDeletionReport,
  WorkflowError,
  ReclaimVersionChanged,
  TERMINAL_PHASES,
  classifyInProgressClaims,
  deriveRunPhase,
  describeClaimHolder,
  leaseClause,
  leaseFactOf,
  noLongerTerminalReason,
  resumeWay,
} from '@sensigo/realm';
import type { PurgeReport, PurgeSelection } from '@sensigo/realm-store-sqlite';
import { parseDuration } from '../lib/parse-duration.js';
import { RUN_PHASE_WORDS, writerCtx } from '../output/writer.js';
import { removeOldCopies, type Removed } from '../extensions/old-copies.js';
import { openCliHome } from '../lib/home.js';
import { takenPhrase } from '../lib/holder-render.js';
// Gap 1, unit A0: the listing that reads no model call's text.
import {
  getWorkflowForRun,
  scanListedRuns,
  type ListedRecord,
  type ListedSnapshot,
} from '@sensigo/realm';

export type PurgeEligibility =
  | { eligible: true; overriddenClaimStep?: string | undefined }
  | { eligible: false; reason: string };

/**
 * The safety-critical selection predicate (mirrors `isAutoReclaimable` in reclaim.ts) — mode-aware
 * (issue #107 correction): the caller MUST state whether this is an explicit single-id purge
 * (`explicit: true` — the operator named this exact run) or a batch/cron sweep (`explicit: false`).
 * There is no default; a future call site is forced to pick a mode rather than silently inheriting
 * the more permissive one.
 *
 * Worst-claim-wins ordering across every in-progress claim on the run:
 *  1. `healthy` (future deadline) → REFUSE in both modes. No override — the runner is provably
 *     still alive; this is the one hard line purge will never cross.
 *  2. `claim_unknown_age` (no deadline — agent step / finalizer-bearing / pre-#101 run) → refuse in
 *     batch (a cron sweep cannot prove the runner is dead and must not guess — mirrors
 *     `reclaim.isAutoReclaimable`'s own refusal of this exact state), but ELIGIBLE when explicit —
 *     the operator named this run directly, which is deliberate judgment a batch sweep can't make.
 *  3. `claim_stale` (past deadline) or no in-progress claim at all → eligible in both modes.
 *
 * A run this predicate rejects can never enter `selected`; an explicit-mode acceptance of case 2
 * carries `overriddenClaimStep` so the report can surface that the override fired.
 */
export function isPurgeEligible(
  // #715 (b) (D6-17): one snapshot — the record and the reading it is judged at; no default clock.
  // Gap 1, unit A0: a listing's snapshot too (every `Snapshot` is one).
  snapshot: ListedSnapshot,
  opts: { explicit: boolean },
): PurgeEligibility {
  const { record: run } = snapshot;
  // issue #279 (increment 2, PR-C — D-3 leg iii): derive, never trust the persisted run_phase — a
  // grandfathered terminal-with-stale-gate record (the #282 class) must be recognized as terminal
  // (and therefore purge-eligible, subject to the claim checks below) on its TRUE phase.
  if (!TERMINAL_PHASES.has(deriveRunPhase(run))) {
    // issue #558 PR-C: RENDER the derived phase too — the decision above already derives, so
    // printing the persisted label made the refusal name a phase the run is not in.
    return {
      eligible: false,
      reason: `not terminal (phase: '${writerCtx().word(deriveRunPhase(run), RUN_PHASE_WORDS)}')`,
    };
  }

  const claims = classifyInProgressClaims(snapshot);
  // #729 CW-4b: a leased claim's reason names who took the step and when (the claim exists, so the
  // store's keeping of claims is never read).
  const takenOn = (step: string): string => {
    const claim = run.claims?.[step];
    const described = describeClaimHolder(claim, true, leaseFactOf(snapshot, claim));
    const at = described.since !== undefined ? ` at ${described.since}` : '';
    return `run carries a claim on step '${step}', ${takenPhrase(described, writerCtx())}${at}`;
  };

  const healthyClaim = claims.find((c) => c.state === 'healthy');
  if (healthyClaim !== undefined) {
    return {
      eligible: false,
      // #729 CW-4b: a held lease says what its check found, never that a runner may still work it.
      reason:
        healthyClaim.lease !== undefined
          ? `${takenOn(healthyClaim.step)}; ${leaseClause(healthyClaim.lease)}`
          : `run carries a future-deadline claim on step '${healthyClaim.step}' ` +
            `(deadline: ${healthyClaim.deadline}) — a live runner may still be working it`,
    };
  }

  // #729 CW-3a (§4.4): a claim under a lease whose state is not known is never removed, with or
  // without --force (a held lease is the future-deadline refusal above; a not-held one is stale).
  const unknownLease = claims.find(
    (c) => c.lease !== undefined && (c.lease.state === 'absent' || c.lease.state === 'unknown'),
  );
  if (unknownLease !== undefined) {
    return {
      eligible: false,
      // #729 CW-4b correction 1: the refusal in a sentence of its own (an absent lease's phrase has its own "so …").
      reason: `${takenOn(unknownLease.step)}; ${leaseClause(unknownLease.lease!)}. Purge does not remove it, with or without --force`,
    };
  }

  const unknownAgeClaim = claims.find((c) => c.state === 'claim_unknown_age');
  if (unknownAgeClaim !== undefined) {
    if (!opts.explicit) {
      return {
        eligible: false,
        reason:
          `run carries an indeterminate-age claim on step '${unknownAgeClaim.step}' ` +
          `(no deadline recorded — a runner may or may not still be working it); skipped in batch; ` +
          `run 'realm run purge ${run.id} --force' to purge it explicitly.`,
      };
    }
    return { eligible: true, overriddenClaimStep: unknownAgeClaim.step };
  }

  return { eligible: true };
}

export interface PurgeCandidate {
  run: ListedRecord;
  bytes: number;
  resumable: boolean;
  /**
   * Set (to the step name) when this run was selected ONLY because an explicit single-id purge
   * accepted a `claim_unknown_age` (indeterminate-age) claim that batch mode would have skipped
   * (issue #107 correction). Always undefined for a batch-mode selection.
   */
  overriddenClaimStep?: string | undefined;
  /**
   * Callback B2: set (to the callback's host label, never its address) when an explicit single-id
   * purge selected a run whose callback row is still `pending`: the purge drops the callback with the
   * run, and the report says so. Always undefined for a batch-mode selection: a sweep holds such a run
   * until its delivery window has ended, then purges it with no line.
   */
  undeliveredCallbackHost?: string | undefined;
}

/**
 * Callback B2: run `runId`'s callback row, its host and `finished_at`, when it is still `pending`;
 * undefined for no row, a delivered or failed one, or a store that keeps no callback store. Takes no
 * reading.
 */
async function pendingCallback(
  store: Pick<RunStore, 'callbacks'>,
  runId: string,
): Promise<{ host: string; finishedAt: string | undefined } | undefined> {
  const view = await store.callbacks?.read(runId);
  return view?.status === 'pending' ? { host: view.host, finishedAt: view.finished_at } : undefined;
}

/**
 * Callback B2: why a batch sweep keeps run `run` at `at` (its snapshot's reading): its callback is
 * still pending, and the delivery window plus the grace has not passed since its anchor (the row's
 * `finished_at` when set, else the run's `updated_at`). At or after that instant it is not kept. An
 * anchor that cannot be read keeps it (a destructive act fails closed) and names the way out.
 */
async function callbackHoldReason(
  store: Pick<RunStore, 'callbacks'>,
  run: ListedRecord,
  at: Date,
): Promise<string | undefined> {
  const pending = await pendingCallback(store, run.id);
  if (pending === undefined) return undefined;
  const anchor = parseStamp(pending.finishedAt ?? run.updated_at);
  const waiting = `its callback to ${pending.host} is still waiting to be delivered`;
  if (anchor === undefined)
    return `${waiting} and its end time cannot be read; run 'realm run purge ${run.id} --force' to purge it anyway`;
  const ends = anchor + (CALLBACK_DELIVERY_WINDOW_SECONDS + CALLBACK_PURGE_GRACE_SECONDS) * 1000;
  const release = new Date(ends).toISOString();
  return isPastDeadline(release, at) ? undefined : `${waiting}; the run is kept until ${release}`;
}

export interface PurgeRunsResult {
  /** Runs selected for purge (eligible, and — in batch mode — past the age threshold). */
  selected: PurgeCandidate[];
  /** Runs considered but rejected by `isPurgeEligible`, with the reason. */
  skipped: Array<{ runId: string; reason: string }>;
  /** Populated only when `dryRun` is false: runs actually deleted. */
  purged: string[];
  /**
   * Issue #189 — per purged run, the bytes its stores actually reported freeing. The receipt,
   * as distinct from the projection in `selected[].bytes`.
   */
  freed_bytes: Record<string, number>;
  /**
   * Issue #189 — runs that were REFUSED after earlier stores had already deleted real bytes.
   * Keyed by runId; `stores` counts how many of this run's artifact stores reported a nonzero
   * free before the refusal. Empty for a refusal that freed nothing.
   */
  partial_frees: Record<string, { bytes: number; stores: number }>;
  /** Populated only when `dryRun` is false: a concurrent/prior purge had already removed it — never a failure. */
  already_purged: string[];
  /**
   * Populated only when `dryRun` is false (issue #184): the run could not be deleted right now
   * because another writer holds its lock (`ELOCKED`), or because it is no longer terminal (a
   * concurrent `realm run resume` raced the purge) — `STATE_RUN_BUSY` from the anchor store. NEVER a
   * failure: a live writer self-heals, and a stale lock is eventually stolen.
   */
  blocked: Array<{ runId: string; reason: string }>;
  /** Populated only when `dryRun` is false: deletion genuinely failed. */
  failed: Array<{ runId: string; error: string }>;
  /**
   * #616 PR-2c c9: set only when a SQLite home's purge deleted the runs (`dryRun` false, a `purge`
   * given): the bytes the store file shrank by on disk (a floor: pages still in the write-ahead log
   * do not show), whether its checkpoint answered busy (another process was using the file, so the
   * log was not reset), and (c10a-3b-ii) why the free pages were not all returned, when they were not.
   */
  store_file?: { reclaimed_bytes: number; checkpoint_busy: boolean; pages_not_returned?: string };
  /**
   * Gap 3: how many saved memory entries of the deleted runs (in a dry run, of the selected ones) are
   * still there: a purge leaves them. Set by the command, which has the home to ask.
   */
  saved_entries?: number;
}

/**
 * #616 PR-2c c9: a SQLite home's purge (`RealmHome.purge`): it deletes the runs it is handed, each at
 * the version it was selected at, judging each one itself, and reports what it did.
 */
export type HomePurge = (selection: readonly PurgeSelection[]) => Promise<PurgeReport>;

export interface PurgeRunsOptions {
  /** Single-run mode: the run to purge. Mutually exclusive with `olderThan`. */
  runId?: string | undefined;
  /** Batch mode: purge every eligible run idle at least this long (e.g. "30d", "6h"). */
  olderThan?: string | undefined;
  /** Batch mode: restrict to runs of this workflow. */
  workflow?: string | undefined;
  /** Default true (safe). Only when explicitly false does this function delete anything. */
  dryRun?: boolean | undefined;
  /**
   * issue #625 PR-2a (decision C213): where each run's workflow is read, so `resumable` is the
   * resume command's own rule (core's `resumeWay` — a cleanup step `realm run resume --from`
   * refuses is no path). Absent, or a workflow that cannot be read: see {@link resumableOf}.
   */
  workflows?: Pick<WorkflowRegistrar, 'get' | 'getVersion'> | undefined;
}

/**
 * A workflow that answers every step name as a step that is not a cleanup step — for a run whose
 * workflow cannot be read here (decision C213).
 */
const UNREAD_WORKFLOW = {
  steps: new Proxy({} as Record<string, { execution?: string }>, { get: () => ({}) }),
};

/**
 * Whether `realm run resume` takes a failed step of the run (decision C213): core's `resumeWay` —
 * the one rule `realm run resume`'s own checks are, read by every surface that offers resume — over
 * the run's workflow. When that workflow cannot be read, resume refuses until it is registered
 * again, and only the workflow tells a cleanup step from another: every failed step is then counted
 * as one it may take (the old count — a path a purge could destroy).
 */
async function resumableOf(
  run: ListedRecord,
  workflows: Pick<WorkflowRegistrar, 'get' | 'getVersion'> | undefined,
): Promise<boolean> {
  const workflow =
    workflows === undefined
      ? undefined
      : await getWorkflowForRun(workflows, run, {
          retryVerb: 'purge again',
          verb: 'purge',
          terminalOk: true,
        }).catch(() => undefined);
  return resumeWay(run, workflow ?? UNREAD_WORKFLOW) !== undefined;
}

/**
 * Selects eligible run(s) (single `runId` or a batch aged past `olderThan`), reports bytes and
 * resumability, and — when `dryRun` is false — deletes them. #616 PR-2c c9: given `purge` (a SQLite
 * home's), the selected runs are deleted by it instead, each with the version it was selected at, and
 * its report is routed as below ({@link purgeThroughHome}); `artifactStores` then serve the preview's
 * stats only. Without it (the JSON stores), deletion is anchor-structural (issue
 * #184): every `artifactStores` entry (non-anchor stores only) must succeed BEFORE
 * `anchorStore.deleteAllForRun` — the `JsonFileStore` run file (the JSON arm, unreachable from the
 * CLI since c10a-3a: every command passes `purge`; PR-3 deletes it) — is ever called, and only on
 * total success. Any throw before that point leaves the anchor (and therefore the run) intact —
 * the crash-anchor property is now structural (guaranteed by this function's control flow), not
 * merely positional (an array-ordering convention a future edit could silently break — see
 * `purge-guard.test.ts`'s ANCHOR checks for the source-text half of this guarantee).
 *
 * Continue-on-error across the batch: a `STATE_RUN_NOT_FOUND` hit while deleting (a concurrent
 * purge already removed it) is bucketed as `already_purged`; a `STATE_RUN_BUSY` hit (another
 * writer holds the lock, or the run was resumed since selection — issue #184) is bucketed as
 * `blocked`; neither is ever a `failed`.
 */
export async function purgeRuns(
  options: PurgeRunsOptions,
  anchorStore: Pick<RunStore, 'get' | 'scan' | 'callbacks'> &
    PerRunArtifactStore & { readonly runsDirPath?: string },
  artifactStores: PerRunArtifactStore[],
  purge?: HomePurge,
): Promise<PurgeRunsResult> {
  const dryRun = options.dryRun ?? true;
  const runsDir = anchorStore.runsDirPath;

  const candidates: Array<{
    run: ListedRecord;
    overriddenClaimStep?: string | undefined;
    undeliveredCallbackHost?: string | undefined;
  }> = [];
  const skipped: Array<{ runId: string; reason: string }> = [];

  if (options.runId !== undefined) {
    const snapshot = await anchorStore.get(options.runId);
    const run = snapshot.record;
    // explicit: true — the operator named this exact run, so a claim_unknown_age claim is an
    // eligible override, never a healthy one (issue #107 correction).
    const verdict = isPurgeEligible(snapshot, { explicit: true });
    if (verdict.eligible) {
      // Callback B2: naming the run is the override of the callback hold too; the report says what
      // it drops.
      const pending = await pendingCallback(anchorStore, run.id);
      candidates.push({
        run,
        overriddenClaimStep: verdict.overriddenClaimStep,
        undeliveredCallbackHost: pending?.host,
      });
    } else {
      skipped.push({ runId: run.id, reason: verdict.reason });
    }
  } else {
    const thresholdMs = options.olderThan !== undefined ? parseDuration(options.olderThan) : 0;
    // #616 PR-2c c4: every page of the store's scan, of one workflow when one is given.
    // Gap 1, unit A0: listed, so no model call's text is read; each run is purged by its id.
    const snapshots: ListedSnapshot[] = [];
    const filter = options.workflow === undefined ? {} : { workflow: options.workflow };
    for await (const page of scanListedRuns(anchorStore, filter, { pageSize: 1000 })) {
      for (const item of page.items) if (item.kind === 'run') snapshots.push(item.run);
    }
    // #715 (b) (D-26): each row judged at its own snapshot's `at`.
    for (const snapshot of snapshots) {
      const run = snapshot.record;
      // explicit: false — a batch/cron sweep cannot prove an indeterminate-age claim's runner is
      // dead, so claim_unknown_age is refused here (skipped+warned below), not overridden.
      const verdict = isPurgeEligible(snapshot, { explicit: false });
      if (!verdict.eligible) {
        // Only a terminal-but-blocked run (a future or indeterminate-age claim) is a noteworthy
        // skip+warn — a plain non-terminal run isn't a purge candidate in the first place and
        // needn't be noisy. Derives (issue #279, increment 2, PR-C — D-3 leg iii).
        if (TERMINAL_PHASES.has(deriveRunPhase(run))) {
          skipped.push({ runId: run.id, reason: verdict.reason });
        }
        continue;
      }
      // #715 (b) (D-25, D-26): the idle age through the one stamp reader at the row's own reading —
      // an unparseable stamp has no age, so a by-age sweep does not select it (its NaN used to pass).
      const stamp = readInstant(run.updated_at, 'past_event', snapshot.at);
      if ('absent' in stamp || snapshot.at.getTime() - stamp.ms < thresholdMs) continue;
      // Callback B2: after the age test, so a sweep warns only for a run it would otherwise delete.
      const held = await callbackHoldReason(anchorStore, run, snapshot.at);
      if (held !== undefined) {
        skipped.push({ runId: run.id, reason: held });
        continue;
      }
      candidates.push({ run, overriddenClaimStep: verdict.overriddenClaimStep });
    }
  }

  // One readdir up front (batch or single) → passed as dirEntries to every store, so a batch of N
  // runs costs O(readdir) once, not O(N × readdir) per JsonTraceBufferStore glob scan. #616 PR-2c
  // c9: only for a store with a runs folder (a SQLite home has none, and its stores ignore it).
  let dirEntries: string[] = [];
  if (runsDir !== undefined) {
    try {
      dirEntries = await readdir(runsDir);
    } catch {
      dirEntries = [];
    }
  }

  const selected: PurgeCandidate[] = [];
  for (const { run, overriddenClaimStep, undeliveredCallbackHost } of candidates) {
    // issue #189: every byte figure is now a number a STORE reported about its OWN artifacts.
    // This used to substring-scan `runsDir` for filenames containing the runId — a caller reading
    // another store's filename layout, which structurally could not see the content-addressed
    // idempotency pointer and had no way to know what else it was missing.
    //
    // A stat that THROWS aborts the whole command before anything is deleted (the gc listOrphans
    // posture): fabricating a 0 for an artifact we cannot read is exactly the lie this change
    // exists to end, and it would be worse here than in a preview — under --force the operator
    // would be shown an under-count and then delete against it.
    let bytes = 0;
    for (const store of artifactStores)
      bytes += (await store.statAllForRun(run.id, dirEntries)).bytes;
    bytes += (await anchorStore.statAllForRun(run.id, dirEntries)).bytes;
    selected.push({
      run,
      bytes,
      // Derives (issue #279, increment 2, PR-C — D-3 leg iii). issue #558 PR-C: a resumable PHASE
      // is not enough — `resume --from <step>` requires the step to be in `failed_steps`
      // (`resume.ts:131`), so an abandoned run with none has no resume path to destroy and the
      // line must not claim one. Decision C213: nor is a failed cleanup step (resume refuses it) —
      // the rule is core's `resumeWay`.
      resumable: await resumableOf(run, options.workflows),
      overriddenClaimStep,
      undeliveredCallbackHost,
    });
  }

  const result: PurgeRunsResult = {
    selected,
    skipped,
    purged: [],
    freed_bytes: {},
    partial_frees: {},
    already_purged: [],
    blocked: [],
    failed: [],
  };
  if (dryRun) return result;
  if (purge !== undefined) return purgeThroughHome(result, anchorStore, purge);

  for (const { run } of selected) {
    // Accumulated as each store reports, so a run that is refused PART-WAY still knows what was
    // already freed before the refusal. Reported on that run's own line rather than folded into
    // the headline — see the disclosure below.
    let freedThisRun = 0;
    let storesFreed = 0;
    try {
      // Re-check the run still exists immediately before deleting — closes the window against a
      // concurrent purge that already removed it between selection and here. A STATE_RUN_NOT_FOUND
      // surfacing here means "already gone," which the catch below routes to already_purged.
      await anchorStore.get(run.id);
      for (const store of artifactStores) {
        if (hasDeleteAllForRunFenced(store)) {
          // issue #207 PR-2 (D3 §5; data since #616 PR-0): fenced — the store re-verifies at
          // destruction time, inside its own critical section, against the run it reads there (its
          // run reader is the anchor store — the CLI action constructs it so). issue #715 (a)
          // (D6-9, D6-50): the fence is the run's version AT SELECTION (`run_at_version`): a run
          // that changed since — resumed, re-terminalised, its finalizer completed — is refused
          // before any of its files goes. A run at that version is the run selected, hence
          // terminal, so the terminal re-check is subsumed; an absent run is refused too
          // (`STATE_RUN_NOT_FOUND` → already_purged).
          const report = await store.deleteAllForRunFenced(
            run.id,
            { kind: 'run_at_version', version: run.version },
            dirEntries,
          );
          if (report.bytes_deleted > 0) {
            freedThisRun += report.bytes_deleted;
            storesFreed++;
          }
        } else {
          // Non-declaring artifact store (e.g. JsonFileFailedAttemptStore — issue #207 PR-2, D3 §5
          // residual 4): the sidecar delete remains UNFENCED, a named residual (telemetry-grade,
          // best-effort by that store's own contract — not run-record evidence, not
          // acknowledged-durable data; the anchor stays #184-protected regardless).
          const report = await store.deleteAllForRun(run.id, dirEntries);
          if (report.bytes_deleted > 0) {
            freedThisRun += report.bytes_deleted;
            storesFreed++;
          }
        }
      }
      // The anchor LAST, and only on total success (issue #184) — structural crash-anchor: any
      // throw above (from a non-anchor artifact store) never reaches this line, so the run file
      // is guaranteed intact for re-enumeration on the next pass. issue #715 (a): the anchor's own
      // second guard is the version at selection (`expectVersion`, D6-50).
      const anchorReport = await anchorStore.deleteAllForRun(run.id, dirEntries, {
        expectVersion: run.version,
      });
      freedThisRun += anchorReport.bytes_deleted;
      result.purged.push(run.id);
      result.freed_bytes[run.id] = freedThisRun;
    } catch (err) {
      // A run refused here may still have had real bytes freed by the stores that ran BEFORE the
      // refusal (an anchor ELOCKED, a no_longer_terminal re-check, a mid-sweep fence refusal).
      // Recorded so the run's own line can say so — silently dropping it would tell an
      // operator nothing was freed when something was.
      if (freedThisRun > 0) {
        result.partial_frees[run.id] = { bytes: freedThisRun, stores: storesFreed };
      }
      if (
        err instanceof ReclaimVersionChanged ||
        (err instanceof WorkflowError && err.code === 'STATE_SNAPSHOT_MISMATCH')
      ) {
        // issue #715 (a) (D6-50): the run changed since it was selected — the artifact fence
        // (`ReclaimVersionChanged`) or the anchor's `expectVersion` (STATE_SNAPSHOT_MISMATCH)
        // refused it. Its outcome keeps purge's own words (never the fence's reclaim-worded
        // message): re-read it once and say why.
        const outcome = await changedSinceSelected(
          anchorStore,
          run.id,
          result.partial_frees[run.id] !== undefined,
        );
        if (outcome.kind === 'already_purged') result.already_purged.push(run.id);
        else if (outcome.kind === 'failed')
          result.failed.push({ runId: run.id, error: outcome.error });
        else result.blocked.push({ runId: run.id, reason: outcome.reason });
      } else if (err instanceof WorkflowError && err.code === 'STATE_RUN_NOT_FOUND') {
        // already_purged contributes nothing: the pre-delete re-check above throws before any
        // store runs, so no report is ever collected on this path.
        result.already_purged.push(run.id);
      } else if (err instanceof WorkflowError && err.code === 'STATE_RUN_BUSY') {
        const reason = err.details['reason'];
        result.blocked.push({
          runId: run.id,
          reason: typeof reason === 'string' ? reason : err.message,
        });
      } else {
        result.failed.push({
          runId: run.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  return result;
}

/**
 * #616 PR-2c c9: the selected runs deleted by a SQLite home's purge, its report routed as the per-store
 * loop above routes the same errors: a run purged → `purged` with its stores' bytes; gone before its
 * batch read it → `already_purged`; refused because it changed since selection
 * (`STATE_SNAPSHOT_MISMATCH`) → re-read and worded by {@link changedSinceSelected}; refused
 * `STATE_RUN_BUSY` (`no_longer_terminal`, `drain_pending`) → `blocked` with its reason; a failed batch
 * → `failed`. A purge a refusal stopped carries it for every run it did not attempt, routed the same
 * way. Nothing frees part of a run here, so `partial_frees` stays empty. The store file's shrink and
 * its checkpoint's answer go to `store_file`.
 */
async function purgeThroughHome(
  result: PurgeRunsResult,
  anchorStore: Pick<RunStore, 'get'>,
  purge: HomePurge,
): Promise<PurgeRunsResult> {
  const report = await purge(
    result.selected.map(({ run }) => ({ runId: run.id, version: run.version })),
  );
  for (const run of report.runs) {
    if (run.outcome === 'purged') {
      result.purged.push(run.runId);
      result.freed_bytes[run.runId] = run.bytes_deleted;
    } else if (run.outcome === 'already_gone') {
      result.already_purged.push(run.runId);
    } else if (
      run.outcome === 'blocked' &&
      run.error instanceof WorkflowError &&
      run.error.code === 'STATE_SNAPSHOT_MISMATCH'
    ) {
      const outcome = await changedSinceSelected(anchorStore, run.runId, false);
      if (outcome.kind === 'already_purged') result.already_purged.push(run.runId);
      else if (outcome.kind === 'failed')
        result.failed.push({ runId: run.runId, error: outcome.error });
      else result.blocked.push({ runId: run.runId, reason: outcome.reason });
    } else {
      routeRefusal(result, run.runId, run.error);
    }
  }
  for (const runId of report.stopped?.not_attempted ?? []) {
    routeRefusal(result, runId, report.stopped?.error);
  }
  const checkpoint = report.checkpoint;
  const vacuumError = report.vacuum?.error;
  result.store_file = {
    reclaimed_bytes: report.file_bytes_reclaimed,
    checkpoint_busy: checkpoint !== undefined && 'busy' in checkpoint && checkpoint.busy !== 0,
    ...(vacuumError === undefined ? {} : { pages_not_returned: vacuumReason(vacuumError) }),
  };
  return result;
}

/**
 * Why the free pages were not all returned, in the purge line's words (#616 PR-2c c10a-3b-ii). The
 * store's own messages say "Nothing was written" and name paths; neither is right here, the deletes
 * stood. A plain error is SQLite's own message, without its trailing period.
 */
export function vacuumReason(error: unknown): string {
  if (error instanceof WorkflowError) {
    if (error.code === 'STATE_RUN_BUSY') return 'another process was using the store';
    if (error.code === 'STATE_STORE_FULL') return 'the disk is full';
    return error.code;
  }
  return (error instanceof Error ? error.message : String(error)).replace(/\.$/, '');
}

/** A refused or failed run of a SQLite home's purge: `STATE_RUN_BUSY` → `blocked` with its reason, else `failed`. */
function routeRefusal(result: PurgeRunsResult, runId: string, err: unknown): void {
  if (err instanceof WorkflowError && err.code === 'STATE_RUN_BUSY') {
    const reason = err.details['reason'];
    result.blocked.push({ runId, reason: typeof reason === 'string' ? reason : err.message });
  } else {
    result.failed.push({ runId, error: err instanceof Error ? err.message : String(err) });
  }
}

/** The subset of the fenced trio purge actually calls (issue #207 PR-2) — a store-shape check,
 *  not an import from `@sensigo/realm`'s `TraceBufferStore`, since `artifactStores` is typed as
 *  `PerRunArtifactStore[]` (narrower) and a concrete store (e.g. `JsonTraceBufferStore`) may
 *  additionally implement this. */
interface DeleteAllForRunFencedCapable {
  deleteAllForRunFenced(
    runId: string,
    fence: RunScopedFencePredicate,
    dirEntries?: readonly string[],
  ): Promise<ArtifactDeletionReport>;
}

function hasDeleteAllForRunFenced(
  store: PerRunArtifactStore,
): store is PerRunArtifactStore & DeleteAllForRunFencedCapable {
  return (
    typeof (store as Partial<DeleteAllForRunFencedCapable>).deleteAllForRunFenced === 'function'
  );
}

/**
 * issue #715 (a) (D6-50): what a run refused by the version guards (the artifact fence, the anchor's
 * `expectVersion`) became — read once more from the anchor store. Gone ⇒ `already_purged`; any other
 * read failure ⇒ `failed` with that error, as before; present and its DERIVED phase not terminal (a
 * resume) ⇒ `blocked` with the sentence a resume always printed — without its "refusing to purge its
 * trace buffer" when `freed` (an artifact store had already freed bytes, so that clause would be
 * false; #715 (a) correction 1, C-1); present and terminal (a finalizer completed, or a resume and
 * re-terminalise) ⇒ `blocked` as `changed_since_selected`.
 */
async function changedSinceSelected(
  anchorStore: Pick<RunStore, 'get'>,
  runId: string,
  freed: boolean,
): Promise<
  | { kind: 'already_purged' }
  | { kind: 'failed'; error: string }
  | { kind: 'blocked'; reason: string }
> {
  let now: RunRecord;
  try {
    now = (await anchorStore.get(runId)).record;
  } catch (err) {
    if (err instanceof WorkflowError && err.code === 'STATE_RUN_NOT_FOUND') {
      return { kind: 'already_purged' };
    }
    return { kind: 'failed', error: err instanceof Error ? err.message : String(err) };
  }
  if (!TERMINAL_PHASES.has(deriveRunPhase(now))) {
    return {
      kind: 'blocked',
      reason: freed
        ? `run '${runId}' is no longer terminal (resumed since selection)`
        : noLongerTerminalReason(runId),
    };
  }
  return { kind: 'blocked', reason: 'changed_since_selected' };
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * The override-transparency phrase (issue #107 correction): every candidate purged only because an
 * explicit single-id override accepted its indeterminate-age claim must say so, in both dry-run and
 * force output — this can only ever be non-empty for a single-id selection (batch always calls
 * `isPurgeEligible` with `explicit: false`, so a `claim_unknown_age` run there lands in `skipped`,
 * never `selected` — see `purgeRuns`).
 */
function overriddenClaimPhrase(step: string, dryRun: boolean): string {
  const verb = dryRun ? 'would purge' : 'purged';
  return (
    `${verb} despite an indeterminate-age claim on step '${step}' (no deadline recorded — a runner ` +
    `may or may not still be working it; explicit single-run override proceeds anyway)`
  );
}

/** Callback B2: what an explicit single-id purge drops with a run whose callback is still pending. */
function undeliveredPhrase(host: string, dryRun: boolean): string {
  return `callback to ${host} not delivered; ${dryRun ? 'would be dropped' : 'dropped'} with the run`;
}

/** Gap 3: what a purge of `runs` runs leaves in saved memory; nothing to say when they saved nothing. */
function printSavedEntries(entries: number | undefined, runs: number, dryRun: boolean): void {
  if (entries === undefined || entries === 0) return;
  const who = runs === 1 ? (dryRun ? 'It' : 'This run') : dryRun ? 'They' : 'These runs';
  const what =
    entries === 1
      ? '1 entry for later runs. That stays'
      : `${entries} entries for later runs. Those stay`;
  console.log(`${who} saved ${what}: see realm memory list.`);
}

/** What went with the last run that needed it: copies of project code and listed files, and kept Nodes. */
function printRemovedCopies({ copies, listed, bytes, nodes }: Removed): void {
  for (const node of nodes)
    console.log(`Removed Node ${node.version}, which no run needs (${formatBytes(node.bytes)}).`);
  const what = [
    { n: copies, of: 'project code' },
    { n: listed, of: 'listed files' },
  ].flatMap(({ n, of }) => (n > 0 ? [`${n === 1 ? '1 copy' : `${n} copies`} of ${of}`] : []));
  if (what.length > 0)
    console.log(`Removed ${what.join(' and ')} that no run needs (${formatBytes(bytes)}).`);
}

/** Prints the dry-run / force report shared by both single-run and batch mode. */
/**
 * Exported for tests (issue #189): the force line's wording carries the provenance claim
 * ("store-reported"), and the partial-free disclosure only exists in rendered output — neither is
 * observable from `purgeRuns`'s return value alone.
 */
export function printPurgeReport(result: PurgeRunsResult, dryRun: boolean): void {
  for (const s of result.skipped) {
    console.warn(`⚠ skipping ${s.runId}: ${s.reason}`);
  }

  if (result.selected.length === 0) {
    console.log('No eligible runs found to purge.');
    return;
  }

  const resumableCount = result.selected.filter((c) => c.resumable).length;
  // issue #558 PR-C: at ZERO the line must not warn about destroying a resume path that does not
  // exist — the number was made true (a `failed_steps` conjunct) and the sentence around it was
  // still promising a destroyed path for zero runs (executed on the built CLI). The destroy
  // clause is rendered only when there is a path to destroy.
  const resumableLine =
    resumableCount === 0
      ? `None of the ${result.selected.length} selected run(s) ${dryRun ? 'are' : 'were'} resumable via 'realm run resume'.`
      : `${resumableCount} of ${result.selected.length} selected run(s) ` +
        `${dryRun ? 'are' : 'were'} resumable via 'realm run resume' — ` +
        `purging ${dryRun ? 'would destroy' : 'has destroyed'} that path ${dryRun ? 'permanently' : 'for them'}.`;

  if (dryRun) {
    // Dry-run's "to free" total is a PROJECTION over every selected candidate — nothing has been
    // purged yet, so the full selected total is the correct (and only sensible) figure here.
    const totalBytes = result.selected.reduce((sum, c) => sum + c.bytes, 0);
    console.log(
      `${result.selected.length} run(s) WOULD be purged (${formatBytes(totalBytes)} to free):`,
    );
    for (const c of result.selected) {
      const override =
        c.overriddenClaimStep !== undefined
          ? ` — ${overriddenClaimPhrase(c.overriddenClaimStep, true)}`
          : '';
      console.log(
        `  • ${c.run.id}  (${writerCtx().word(c.run.run_phase, RUN_PHASE_WORDS)}, ${formatBytes(c.bytes)})${override}`,
      );
      if (c.undeliveredCallbackHost !== undefined)
        console.log(`  ⚠ ${c.run.id}: ${undeliveredPhrase(c.undeliveredCallbackHost, true)}`);
    }
    printSavedEntries(result.saved_entries, result.selected.length, dryRun);
    console.log(`\n${resumableLine}\nRe-run with --force to actually delete.`);
    return;
  }

  // issue #184: sum over ACTUALLY-PURGED runs only — `selected` also includes candidates that
  // ended up already_purged/blocked/failed. issue #189: the figure is now what the STORES
  // reported deleting, not a projection made before the fact.
  //
  // It is a FLOOR under partial failure, deliberately: bytes freed before a refusal are disclosed
  // on that run's own line below rather than folded in here, so "freed" keeps meaning "freed from
  // runs that were fully purged".
  const freedBytes = result.purged.reduce((sum, id) => sum + (result.freed_bytes[id] ?? 0), 0);

  // #616 PR-2c c9: on a SQLite home, the store file's shrink, then what the purge cannot reach.
  const storeFile = result.store_file;
  const shrank =
    storeFile === undefined ? '' : `; realm.db shrank by ${formatBytes(storeFile.reclaimed_bytes)}`;
  console.log(
    `Purged ${result.purged.length}/${result.selected.length} run(s) (${formatBytes(freedBytes)} freed, store-reported${shrank}). ` +
      `${result.already_purged.length} already gone, ${result.blocked.length} blocked, ${result.failed.length} failed.`,
  );
  if (storeFile?.pages_not_returned !== undefined) {
    console.log(
      `realm.db's free pages were not all returned: ${storeFile.pages_not_returned}. ` +
        'The next purge that deletes a run returns them.',
    );
  }
  if (storeFile !== undefined && result.purged.length > 0) {
    console.log('Copies of the deleted runs in backups made before this purge are not touched.');
  }
  printSavedEntries(result.saved_entries, result.purged.length, dryRun);
  if (storeFile?.checkpoint_busy === true) {
    console.log(
      "realm.db's log was not reset: another process was using it. The space is returned at a later " +
        'checkpoint; the deleted text may stay readable in realm.db-wal until a later purge resets ' +
        'the log.',
    );
  }
  for (const c of result.selected) {
    if (c.overriddenClaimStep !== undefined) {
      console.log(`  ⚠ ${c.run.id}: ${overriddenClaimPhrase(c.overriddenClaimStep, false)}`);
    }
    // Callback B2: only for a run actually purged: a blocked, failed or gone run dropped nothing.
    if (c.undeliveredCallbackHost !== undefined && result.purged.includes(c.run.id)) {
      console.log(`  ⚠ ${c.run.id}: ${undeliveredPhrase(c.undeliveredCallbackHost, false)}`);
    }
  }
  // issue #189: a refusal that already freed real bytes says so. Without this the run reads as
  // untouched, and an operator re-running the purge would expect the same figure back.
  const partialSuffix = (runId: string): string => {
    const partial = result.partial_frees[runId];
    return partial === undefined
      ? ''
      : ` (${formatBytes(partial.bytes)} across ${String(partial.stores)} of its artifact stores were already freed before the refusal)`;
  };
  for (const b of result.blocked) {
    console.error(`  ⚠ ${b.runId}: ${b.reason}${partialSuffix(b.runId)}`);
  }
  for (const f of result.failed) {
    console.error(`  ✗ ${f.runId}: ${f.error}${partialSuffix(f.runId)}`);
  }
  console.log(resumableLine);
}

export const purgeCommand = new Command('purge')
  .description(
    'Permanently delete a terminal run and all its co-located artifacts, but not what it saved for later runs (IRREVERSIBLE — dry-run by default)',
  )
  .argument('[run-id]', 'ID of the run to purge; omit when using --older-than for batch mode')
  .option('--force', 'Actually delete (without this, purge only reports what WOULD be deleted)')
  .option(
    '--older-than <duration>',
    'Batch mode: purge every eligible run idle at least this long (e.g. 30d, 6h, 10m)',
  )
  .option('--workflow <id>', 'With --older-than: only consider runs of this workflow')
  .action(
    async (
      runId: string | undefined,
      opts: { force?: boolean; olderThan?: string; workflow?: string },
    ) => {
      if (runId !== undefined && opts.olderThan !== undefined) {
        console.error('Cannot combine a <run-id> with --older-than. Use one or the other.');
        process.exit(1);
      }
      if (runId === undefined && opts.olderThan === undefined) {
        console.error('Provide a <run-id> to purge, or use --older-than for batch mode.');
        process.exit(1);
      }
      if (runId !== undefined && opts.workflow !== undefined) {
        console.error('--workflow is only valid with --older-than.');
        process.exit(1);
      }

      // #616 PR-2a (iii): the one door, opened once, after the flag refusals; the registry is built
      // on its first use.
      const home = await openCliHome();
      const runStore = home.runStore;
      const failedAttemptStore = home.failedAttemptStore;
      // The door's trace buffer reads through the anchor store: the `run_at_version` fence (issue
      // #715 (a)) is evaluated against it, inside the trace buffer's own critical section (#616 PR-0).
      const traceBufferStore = home.traceBufferStore;
      // The crash-anchor is now STRUCTURAL, not positional (issue #184): runStore is passed to
      // purgeRuns as the separate anchorStore argument, and purgeRuns's own control
      // flow guarantees it is only ever deleted after every entry below has succeeded — it is
      // deliberately ABSENT from this array. purge-guard.test.ts's ANCHOR check asserts this
      // absence via source-text; do not re-add it here. Callback B1b: the callback store is in it,
      // so the preview counts the run's callback row, as the purge deletes it.
      const artifactStores: PerRunArtifactStore[] = [
        traceBufferStore, // SqliteTraceBufferStore
        failedAttemptStore, // SqliteFailedAttemptStore
        home.runStore.outbound, // SqliteOutboundLedger
        home.runStore.callbacks, // SqliteCallbackStore
        home.runStore.unsavedTries, // SqliteUnsavedTryStore
      ];

      const dryRun = opts.force !== true;
      try {
        // #616 PR-2c c9/c10a-3a: the fourth argument is the home's own purge, so the store path
        // runs — bounded batches, the free pages returned, the log reset once, the shrink reported.
        const result = await purgeRuns(
          {
            runId,
            olderThan: opts.olderThan,
            workflow: opts.workflow,
            dryRun,
            workflows: home.workflowStore,
          },
          runStore,
          artifactStores,
          home.purge,
        );

        if (runId !== undefined && result.selected.length === 0) {
          // Single-run mode, rejected by isPurgeEligible: a REFUSAL (exit 1), not a quiet skip —
          // mirrors reclaim.ts's explicit per-step refusals.
          const reason = result.skipped[0]?.reason ?? 'not eligible';
          console.error(`Refusing to purge '${runId}': ${reason}.`);
          process.exit(1);
        }

        result.saved_entries = await home.countMemoryOfRuns(
          dryRun ? result.selected.map((c) => c.run.id) : result.purged,
        );
        printPurgeReport(result, dryRun);
        if (!dryRun) printRemovedCopies(await removeOldCopies(home));
        if (result.failed.length > 0) process.exit(1);
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    },
  );
