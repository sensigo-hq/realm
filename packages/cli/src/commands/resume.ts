// resume command — removes a step from failed_steps so it can be re-executed.
//
// issue #279 (increment 1, PR-B): the write itself is now the core-owned pure `applyResume`
// transform (design record §5) — this file's job narrows to the FOUR CLI refusals that must run
// BEFORE it (structural aborted_at guard, a finalizer `--from` target, an unexpired drain lease,
// and the three-way claim classification), then a single atomic `store.update()` of whatever
// `applyResume` computed (its own version-CAS is the whole atomicity story — see that module's
// doc). issue #281 rides here too: applyResume strips `abandoned_at` alongside `terminal_reason`.
import { Command } from 'commander';
import type {
  RunRecord,
  RunStore,
  WorkflowRegistrar,
  ApplyResumeVoidedFinalizer,
  Snapshot,
} from '@sensigo/realm';
import { RUN_PHASE_WORDS, writerCtx } from '../output/writer.js';
import { openCliHome } from '../lib/home.js';

// issue #279 (increment 1, PR-B): NO top-level VALUE import from `@sensigo/realm` — JsonFileStore's
// default runsDir is computed at module-load time (`homedir()`), so a top-level value import here
// would freeze it before any test/caller can override `$HOME` (the abandon.ts precedent). Every
// value this file needs is loaded dynamically inside `resumeRun` itself (cached after the first
// call — cheap on every subsequent one).
//
// issue #285 (2026-08-13): the capture is now fixed at the root — `JsonFileStore`'s (and
// `JsonFileReplayStore`'s) default directory resolves `homedir()` at CONSTRUCTION time, not module
// load (drain.ts's own header carries the full account). A top-level value import here would no
// longer freeze anything. The dynamic-import pattern above stays as-is regardless — not worth the
// churn to unwind for a hazard that no longer exists.

export interface ResumeOptions {
  /** Overrides the claim_unknown_age refusal (§5.4) — the ONLY refusal `--force` can bypass. A
   *  healthy claim and an unexpired drain lease are NEVER force-bypassable. */
  force?: boolean;
}

/**
 * Removes `stepName` from `failed_steps` so the DAG engine can re-evaluate its eligibility on the
 * next execute-step call — via the core `applyResume` transform (design record §5), after the
 * four CLI refusals below all clear.
 *
 * @param runId         The run to resume.
 * @param stepName      The failed step to re-enable.
 * @param runStore      Store holding run records.
 * @param workflowStore Registrar for workflow definitions.
 * @param opts          `force` overrides ONLY the claim_unknown_age refusal.
 * @returns             The finalizers this resume voided (empty on the common no-pendings case).
 */
export async function resumeRun(
  runId: string,
  stepName: string,
  runStore: RunStore,
  workflowStore: WorkflowRegistrar,
  opts: ResumeOptions = {},
): Promise<{
  voided: ApplyResumeVoidedFinalizer[];
  disclosures: string[];
  /** #715 (b) (02 §B.1, D6-17): the resumed record and its write's reading — what the lines after
   *  the resume are judged on; the run is never read again for them. */
  resumed: Snapshot;
}> {
  const {
    WorkflowError,
    applyResume,
    RESUMABLE_PHASES,
    classifyClaim,
    leaseFactOf,
    leaseClause,
    describeClaimHolder,
    DRAIN_LEASE_MAX,
    deriveRunPhase,
    getWorkflowForRun,
    heldVersionHash,
    workflowVersionOf,
    shellWord,
    quotedCommand,
    parseStamp,
  } = await import('@sensigo/realm');
  // #715 (b) (D6-17): the one read; its reading is the instant every check below is made at.
  // #729 CW-1b part 2: `read` whole, so the claims are judged with the lease facts it carries.
  const read = await runStore.get(runId);
  const { record: run, at: runAt } = read;

  // §5.1 — structural, phase-independent (RESUME_REFUSES_ABORTED pin): an aborted run is never
  // resumable, checked directly against aborted_at rather than relying on RESUMABLE_PHASES
  // excluding 'aborted' as a side effect. Checked FIRST and independently of the phase check below
  // — deriveRunPhase(:34-42) always derives phase 'aborted' whenever aborted_at is set (the two
  // can never diverge through any real store write today), so this ordering is what makes the
  // explicit, by-name business rule ("abort ⇒ never resumable") the one that actually fires,
  // rather than silently riding on RESUMABLE_PHASES's exclusion as an unstated implementation
  // detail a future phase-set change could break.
  if (run.aborted_at !== undefined) {
    throw new WorkflowError(
      `Run ${runId} was aborted (step '${run.aborted_at.step_id}') — aborted runs are never ` +
        `resumable.`,
      {
        code: 'STATE_TRANSITION_DENIED',
        category: 'STATE',
        agentAction: 'report_to_user',
        retryable: false,
      },
    );
  }

  // issue #279 (increment 2, PR-C — D-3 leg iv): derive, never trust the persisted run_phase — a
  // grandfathered terminal-with-stale-gate record (the #282 class) must be admitted here on its
  // TRUE (derived) phase, not whatever was last persisted.
  if (!RESUMABLE_PHASES.has(deriveRunPhase(run))) {
    throw new WorkflowError(
      `Run ${runId} is in phase '${writerCtx().word(run.run_phase, RUN_PHASE_WORDS)}', which is not resumable.`,
      {
        code: 'STATE_TRANSITION_DENIED',
        category: 'STATE',
        agentAction: 'report_to_user',
        retryable: false,
      },
    );
  }

  // issue #456: code-keyed one-time-register remedy, shared with every other run-context site.
  const workflow = await getWorkflowForRun(workflowStore, run, {
    retryVerb: 'resume again',
    verb: 'resume',
    // issue #558 PR-T — the happy path here IS terminal: `:84` above refuses any phase outside
    // RESUMABLE_PHASES ({failed, abandoned}, both terminal), so every run that reaches this line
    // is terminal and "register it, then resume again" is TRUE and executable.
    terminalOk: true,
  });

  const targetStep = workflow.steps[stepName];
  if (targetStep === undefined) {
    const held = heldVersionHash(run) === workflowVersionOf(workflow).hash;
    throw new WorkflowError(
      held
        ? `Step '${stepName}' is not in the version of workflow '${run.workflow_id}' this run is held to. ` +
            `If a copy registered since has it: ${writerCtx().cmd(`realm run move ${runId} --force`)}`
        : `Step '${stepName}' not found in workflow '${run.workflow_id}'.`,
      {
        code: 'STEP_NOT_FOUND',
        category: 'ENGINE',
        agentAction: 'report_to_user',
        retryable: false,
      },
    );
  }

  // §5.2 — a finalizer `--from` target is refused (finalizers settle via the drain verb, not
  // resume — resuming one would bypass the ledger's own lease/mark discipline entirely).
  if (targetStep.execution === 'finalizer') {
    throw new WorkflowError(
      `Step '${stepName}' is a finalizer — finalizers cannot be resumed via --from. Use ` +
        `'realm run drain ${runId}' or ${quotedCommand(`--void ${shellWord(stepName)}`)} instead.`,
      {
        code: 'STATE_TRANSITION_DENIED',
        category: 'STATE',
        agentAction: 'report_to_user',
        retryable: false,
      },
    );
  }

  if (!run.failed_steps.includes(stepName)) {
    throw new WorkflowError(`Step '${stepName}' is not in failed_steps for run '${runId}'.`, {
      code: 'STATE_TRANSITION_DENIED',
      category: 'STATE',
      agentAction: 'report_to_user',
      retryable: false,
    });
  }

  const now = runAt;

  // §5.3 — any pending finalizer ledger entry with an UNEXPIRED lease refuses: a drainer is
  // executing RIGHT NOW. Bounded by the §3 clamp (DRAIN_LEASE_MAX) — the wait is short by
  // construction, so there is deliberately NO --force bypass (final-gate F10a).
  for (const [name, entry] of Object.entries(run.finalizer_ledger ?? {})) {
    if (entry.status !== 'pending') continue;
    if (entry.lease_token === undefined || entry.lease_deadline === undefined) continue;
    if ((parseStamp(entry.lease_deadline) ?? NaN) <= now.getTime()) continue; // expired — not held
    const { TAKEN_UP } = await import('../lib/holder-render.js');
    throw new WorkflowError(
      `Run ${runId} has an active drain lease on finalizer '${name}' (expires ` +
        `${entry.lease_deadline}) — ${TAKEN_UP}. Wait for the lease to expire ` +
        `(bounded — leases are clamped to ${DRAIN_LEASE_MAX}s) and retry. Not force-bypassable.`,
      {
        code: 'STATE_TRANSITION_DENIED',
        category: 'STATE',
        agentAction: 'report_to_user',
        retryable: true,
        details: { runId, finalizer: name, lease_deadline: entry.lease_deadline },
      },
    );
  }

  // #729 CW-4b: a leased claim's refusal names who took the step, when, and what its lease showed.
  const { takenPhrase } = await import('../lib/holder-render.js');
  // §5.4 — claims: classifyClaim three-way. healthy ⇒ refuse (no override); claim_unknown_age ⇒
  // refuse UNLESS --force; stale/absent ⇒ released inside applyResume, no refusal here.
  for (const step of run.in_progress_steps) {
    const claim = run.claims?.[step];
    if (claim === undefined) continue; // absent — released inside applyResume
    const lease = leaseFactOf(read, claim);
    const state = classifyClaim(claim, now, lease);
    // #729 CW-4b: the claim's holder and when it was taken, for a leased claim's refusal.
    const taken = (): string => {
      const described = describeClaimHolder(
        claim,
        runStore.persistsClaims === true,
        leaseFactOf(read, claim),
      );
      const at = described.since !== undefined ? ` at ${described.since}` : '';
      return `Step '${step}' was ${takenPhrase(described, writerCtx())}${at}`;
    };
    // #729 CW-3a (§4.4): a claim under a lease whose state is not known is never released, with or
    // without --force (a held lease keeps the HEALTHY refusal below; a not-held one is stale).
    if (!('absent' in lease) && (lease.state === 'absent' || lease.state === 'unknown')) {
      throw new WorkflowError(
        // #729 CW-4b correction 1: the refusal in a sentence of its own (an absent lease's phrase has its own "so …").
        `${taken()}; ${leaseClause(lease)}. Resume does not release it, with or without --force.`,
        {
          code: 'STATE_TRANSITION_DENIED',
          category: 'STATE',
          agentAction: 'report_to_user',
          retryable: false,
          details: { runId, step },
        },
      );
    }
    if (state === 'healthy') {
      throw new WorkflowError(
        // #729 CW-4b: a held lease says what its check found, never that a runner is presumed live.
        !('absent' in lease)
          ? `${taken()}; ${leaseClause(lease)}, so resume does not release it, with or without --force.`
          : `Step '${step}' has a HEALTHY claim (deadline ${claim.deadline}) — a live runner is ` +
              `presumed on it. Resume refuses to disturb live work.`,
        {
          code: 'STATE_TRANSITION_DENIED',
          category: 'STATE',
          agentAction: 'report_to_user',
          retryable: true,
          details: { runId, step },
        },
      );
    }
    if (state === 'claim_unknown_age' && opts.force !== true) {
      throw new WorkflowError(
        `Step '${step}' has an unknown-age claim (no reliable deadline) — its liveness cannot ` +
          `be verified. Re-run with --force to override (only after confirming the runner is ` +
          `actually dead).`,
        {
          code: 'STATE_TRANSITION_DENIED',
          category: 'STATE',
          agentAction: 'report_to_user',
          retryable: false,
          details: { runId, step },
        },
      );
    }
    // claim_stale, or claim_unknown_age with --force: falls through — applyResume releases it.
  }

  const { run: resumedRun, voided, disclosures } = applyResume(run, stepName, workflow);
  const resumed = await runStore.update(resumedRun);
  return { voided, disclosures, resumed };
}

/** Said when the run goes on with code, or `step` with files, that the project has changed since: the move first. */
async function olderCodeLine(
  run: RunRecord,
  step: string,
  workflowStore: WorkflowRegistrar,
): Promise<string | undefined> {
  const { entriesHandedTo, getWorkflowForRun } = await import('@sensigo/realm');
  const { oldCodeWords } = await import('../extensions/code-change.js');
  const { inTerminal } = await import('../lib/run-version.js');
  try {
    const own = await getWorkflowForRun(workflowStore, run, { retryVerb: '', verb: 'resume' });
    const files = entriesHandedTo(own.steps[step], 'path');
    return await oldCodeWords()(run, own, inTerminal, files);
  } catch {
    return undefined; // the resume itself succeeded; the line is advice
  }
}

/** Said when the run goes on by an earlier version than the one registered now: the move first. */
async function earlierVersionLine(
  run: RunRecord,
  step: string,
  workflowStore: Pick<WorkflowRegistrar, 'get' | 'getVersion'>,
): Promise<string | undefined> {
  const { entriesHandedTo, heldVersionHash, workflowVersionOf } = await import('@sensigo/realm');
  const { copyOf, listedChanges } = await import('../extensions/code-change.js');
  let take: string[];
  const held = heldVersionHash(run);
  if (held === undefined) return undefined;
  try {
    const own = await workflowStore.getVersion?.(run.workflow_id, held);
    const newest = workflowVersionOf(await workflowStore.get(run.workflow_id)).hash;
    if (own === undefined || newest === held) return undefined;
    const changed = await listedChanges(run, own, entriesHandedTo(own.steps[step], 'path'));
    take = changed.filter(({ canTake }) => canTake).map(({ name }) => name);
  } catch {
    return undefined; // the resume itself succeeded; the line is advice
  }
  return (
    `It goes on with an earlier version of ${run.workflow_id}` +
    (take.length > 0 ? ` and its own ${copyOf(take)}` : '') +
    '. To use the newest: ' +
    writerCtx().cmd(
      `realm run move ${run.id} ${take.map((name) => `--take ${name} `).join('')}--force`,
    )
  );
}

export const resumeCommand = new Command('resume')
  .description('Remove a step from failed_steps so it can be re-executed')
  .argument('<run-id>', 'ID of the run to resume')
  .requiredOption('--from <step>', 'Name of the failed step to re-enable')
  .option(
    '--force',
    'Override the claim_unknown_age refusal ONLY (never a healthy claim, a claim under a lease whose state is not known, or an unexpired drain lease)',
  )
  .action(async (runId: string, opts: { from: string; force?: boolean }) => {
    // #616 PR-2a (iii): the one door, opened once.
    const home = await openCliHome();
    const runStore = home.runStore;
    const workflowStore = home.workflowStore;
    try {
      const {
        voided,
        disclosures,
        resumed: written,
      } = await resumeRun(runId, opts.from, runStore, workflowStore, {
        ...(opts.force !== undefined ? { force: opts.force } : {}),
      });
      const { DRIVE_PLACEHOLDERS, drivePlaceholders } = await import('../lib/steps-to-come.js');
      // issue #625 PR-2a (D7.5): the resumed run's engine work, and the call that runs it without a
      // model. A JSON read of the registered copy; nothing is added when it cannot be read.
      let view:
        | {
            owedLine: string | undefined;
            stuck: boolean;
            agentReady: boolean;
            drive: string;
            cannotGoOn: string[];
          }
        | undefined;
      try {
        const {
          describePending,
          owedList,
          owedWords,
          getWorkflowForRun,
          cannotGoOnHere,
          composeWaysAt,
          deriveRunPhase,
        } = await import('@sensigo/realm');
        const { advanceNeedsWords, cannotGoOnLines } = await import('./ways-renderer.js');
        // #715 (b) (02 §B.1, D6-17): the resume's own write — never a second load.
        const { record: resumed, at: resumedAt } = written;
        const wf = await getWorkflowForRun(workflowStore, resumed, {
          retryVerb: 'resume again',
          verb: 'resume',
        });
        const pending = describePending(wf, written, undefined);
        // #729 PR-0 (A-10): the run's ways, composed once by core with no registry (an observer,
        // C33), for both the owed line and the cannot-go-on lines.
        const composed = composeWaysAt(resumed, resumedAt, {
          definition: wf,
          persistsClaims: runStore.persistsClaims === true,
          lease_facts: written.lease_facts,
        });
        // issue #923 (C33): resume loads no project code, so the code an owed step needs is a
        // condition said before the `:` (`advanceNeedsWords`, the one producer), never judged here.
        const advance = composed.ways.find((w) => w.verb === 'advance');
        const needs =
          advance !== undefined && advance.verb === 'advance' ? advanceNeedsWords(advance) : '';
        // decision C207: with several owed, where the call stops — never a promise that all run.
        const { steps, until } = owedWords(pending);
        view = {
          owedLine:
            pending.owed.length > 0
              ? // decision C212: the line ends with its command — no full stop.
                `To run ${steps} the engine owes (${owedList(pending)})${until === '' ? '' : `${until},`} without a model${needs === '' ? '' : `, ${needs}`}: realm run advance ${runId}`
              : undefined,
          stuck: cannotGoOnHere(resumed, pending),
          agentReady: pending.agent_steps.length > 0,
          drive: drivePlaceholders(wf, resumed),
          // decision C64: the resumed run cannot go on from here — the steps and the way out,
          // rendered by the CLI's renderer.
          cannotGoOn: cannotGoOnLines(composed, runId, deriveRunPhase(resumed), writerCtx()),
        };
      } catch {
        // The resume itself succeeded; the owed line is advisory.
      }
      // decision C68: when the resumed run cannot go on from here, driving it would only print the
      // cannot-run exit — the steps and the way out (below) take the drive line's place. Decision
      // C205 (round 27 finding 5): the drive only when an agent step is ready — engine work alone is
      // the owed call's (below), which needs no model. With no view, the drive as before.
      const earlier =
        (await earlierVersionLine(written.record, opts.from, workflowStore)) ??
        (await olderCodeLine(written.record, opts.from, workflowStore));
      const noDrive = view !== undefined && (view.stuck || !view.agentReady);
      const drive = view?.drive ?? DRIVE_PLACEHOLDERS;
      console.log(
        `Resumed run '${runId}': step '${opts.from}' re-enabled and run reset to '${writerCtx().word('running', RUN_PHASE_WORDS)}'.` +
          (earlier === undefined ? '' : `\n${earlier}`) +
          (noDrive
            ? ''
            : `\nDrive it with: realm agent --run-id ${runId} ${drive}\n` +
              `Add the other flags the run was driven with, such as --extensions-module, --project or --prompt-cache (realm run inspect ${runId} shows the extension module the run loaded, and, where it recorded them, the model and caching setting of each request).`),
      );
      for (const { disclosure } of voided) {
        console.log(`  ⚠ ${disclosure}`);
      }
      // issue #279 (increment 2, PR-C — D-3 leg ii): a stripped zombie gate, printed AFTER the
      // voided-finalizer lines (same `⚠` loop convention).
      for (const disclosure of disclosures) {
        console.log(`  ⚠ ${disclosure}`);
      }
      if (view !== undefined) {
        if (view.owedLine !== undefined) console.log(view.owedLine);
        for (const line of view.cannotGoOn) console.log(line);
      }
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  });
