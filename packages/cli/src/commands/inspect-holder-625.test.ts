// inspect-holder-625.test.ts — issue #625 (the holder slice, PR-H): what `realm run inspect` PRINTS
// about who took a step and who answered a question, on the real rendered output.
//
//   * the claim line of an in-progress step, and every word it can show for a name that is not there;
//   * the attempt line — "Taken by" for work, "Question opened through" for a question;
//   * the answer line — the choice, the answerer (as stated), how it arrived (#627 W), the token in WORDS;
//   * the read bound — a hand-planted escape sequence prints no byte of itself, on one line.
//
// Every phrase is pinned on the output of `inspectRun` over a hand-built record (no model, no
// network, no `$HOME`). Each assertion carries (a) the change that turns it red and (b) what it
// prints on failure: synthetic names only.
import { describe, it, expect } from 'vitest';
import { inspectRun } from './inspect.js';
import { listRuns } from './list.js';
import type { RunRecord, RunStore, WorkflowRegistrar } from '@sensigo/realm';
import {
  snap,
  doubleClock,
  noSettle,
  neverPurges,
  scanning,
} from '../test-support/snapshot-double.js';
import { makeTempHome } from '../test-support/temp-home.js';

const workflowStore: WorkflowRegistrar = {
  register: async () => {},
  get: async () => {
    throw new Error('not registered');
  },
  list: async () => [],
};

function makeStore(run: RunRecord, persistsClaims = true): RunStore {
  return {
    persistsClaims,
    clock: doubleClock,
    settleStep: noSettle,
    get: async () => snap(run),
    create: async () => ({ ...snap(run), created: true }),
    update: async () => snap(run),
    scan: scanning(() => [run]),
    ...neverPurges,
    claimStep: async () => {
      throw new Error('claimStep is not used by inspect');
    },
  };
}

const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
/** #715 (b) (03 §B.2 A1): the claim's age carries its instant; a line with no instant is not changed. */
const instantless = (line: string): string =>
  line.replace(/ ago \(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\)$/, ' ago (<instant>)');

function baseRun(over: Record<string, unknown>): RunRecord {
  return {
    id: 'run_h625',
    workflow_id: 'wf',
    workflow_version: 1,
    completed_steps: [],
    in_progress_steps: [],
    failed_steps: [],
    skipped_steps: [],
    run_phase: 'running',
    version: 1,
    params: {},
    evidence: [],
    created_at: ago(3_600_000),
    updated_at: ago(60_000),
    terminal_state: false,
    ...over,
  } as unknown as RunRecord;
}

const exec = (stepId: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  step_id: stepId,
  kind: 'execution',
  status: 'success',
  started_at: ago(120_000),
  completed_at: ago(119_000),
  duration_ms: 5,
  input_summary: {},
  output_summary: {},
  evidence_hash: `h-${stepId}`,
  ...extra,
});

/** #729 PR-6a (B8): when every answer here was given, and how the `Answer:` line says it. */
const ANSWERED_AT = '2026-01-01T00:00:01.000Z';
const GIVEN = 'given at 2026-01-01T00:00:01Z';
const answer = (stepId: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  step_id: stepId,
  kind: 'gate_response',
  status: 'success',
  started_at: ago(60_000),
  completed_at: ANSWERED_AT,
  duration_ms: 1,
  input_summary: { choice: 'approve' },
  output_summary: { choice: 'approve' },
  evidence_hash: `a-${stepId}`,
  ...extra,
});

async function render(run: RunRecord, persistsClaims = true): Promise<string> {
  return inspectRun(run.id, makeStore(run, persistsClaims), workflowStore);
}
/** The claim line of `step` — the line right after `In Progress:` that starts with its name. */
const claimLine = (out: string, step: string): string =>
  out.split('\n').find((l) => l.startsWith(`  ${step}: `)) ??
  `<no claim line for ${step}:\n${out}>`;

const PHRASE_UNSHOWABLE =
  'a recorded name that cannot be printed (control characters, or not a name with its source)';
const ESC = '\u001b';

describe('the claim line of an in-progress step', () => {
  const claim = (extra: Record<string, unknown>) => ({
    deadline: null,
    token: 't-never-printed',
    since: ago(5 * 60_000),
    ...extra,
  });

  it('names the program, how its name is known (words) and the door, with how long ago', async () => {
    for (const [by_source, words] of [
      ['derived', 'from the OS user'],
      ['ambient', 'from REALM_OPERATOR'],
      ['stated', 'as stated'],
    ] as const) {
      const out = await render(
        baseRun({
          in_progress_steps: ['work'],
          claims: { work: claim({ holder: { by: 'prog@host', by_source, channel: 'agent' } }) },
        }),
      );
      // (a) red when the class token reaches the screen instead of words, or the door/age goes;
      //     (b) prints the line.
      expect(instantless(claimLine(out, 'work'))).toBe(
        `  work: taken by prog@host (${words}, via agent), 5m ago (<instant>)`,
      );
    }
  });

  it('a step whose question is OPEN reads "question opened through" — never "taken by"', async () => {
    const out = await render(
      baseRun({
        run_phase: 'gate_waiting',
        in_progress_steps: ['confirm'],
        claims: {
          confirm: claim({
            holder: { by: 'prog@host', by_source: 'derived', channel: 'mcp-stdio' },
          }),
        },
        pending_gate: {
          gate_id: 'g-1',
          step_name: 'confirm',
          choices: ['approve', 'reject'],
          opened_at: ago(60_000),
        },
      }),
    );
    expect(instantless(claimLine(out, 'confirm'))).toBe(
      '  confirm: question opened through prog@host (from the OS user, via mcp-stdio), 5m ago (<instant>)',
    );
  });

  it.each([
    [
      'a claim with a since and no holder',
      { since: ago(5 * 60_000) },
      true,
      'no program name was recorded on this claim',
    ],
    [
      'a claim with neither',
      { since: undefined },
      true,
      'claimed before program names were recorded',
    ],
  ])('%s ⇒ the absence word', async (_l, extra, persists, word) => {
    const c: Record<string, unknown> = { deadline: null, token: 't', ...extra };
    if (c['since'] === undefined) delete c['since'];
    const out = await render(
      baseRun({ in_progress_steps: ['work'], claims: { work: c } }),
      persists,
    );
    expect(claimLine(out, 'work')).toContain(word);
  });

  it('no claim at all, on a store that keeps claims ⇒ "no claim is recorded for this step"', async () => {
    const out = await render(baseRun({ in_progress_steps: ['work'] }));
    expect(claimLine(out, 'work')).toBe('  work: no claim is recorded for this step');
  });

  it('no claim on a store that keeps none ⇒ "this run store keeps no claims"', async () => {
    const out = await render(baseRun({ in_progress_steps: ['work'] }), false);
    expect(claimLine(out, 'work')).toBe('  work: this run store keeps no claims');
  });

  it('a HAND-PLANTED holder with an escape sequence prints the ONE unshowable phrase — no byte of the value, one line', async () => {
    const out = await render(
      baseRun({
        in_progress_steps: ['work'],
        claims: {
          work: claim({ holder: { by: `${ESC}[2Jevil`, by_source: 'stated', channel: 'x' } }),
        },
      }),
    );
    // (a) red when the reader stops applying the writer's bound; (b) prints the line.
    // The verb stays: "work: a recorded name …" read as if the step were a name.
    expect(instantless(claimLine(out, 'work'))).toBe(
      `  work: taken by ${PHRASE_UNSHOWABLE}, 5m ago (<instant>)`,
    );
    expect(out).not.toContain(ESC);
    expect(out).not.toContain('evil');
  });

  it('an OVER-LONG stored name is SHOWN capped with the house marker — not withheld', async () => {
    const out = await render(
      baseRun({
        in_progress_steps: ['work'],
        claims: {
          work: claim({ holder: { by: 'n'.repeat(300), by_source: 'stated', channel: 'x' } }),
        },
      }),
    );
    const line = claimLine(out, 'work');
    expect(line).toContain('n'.repeat(200));
    expect(line).not.toContain('n'.repeat(201));
    expect(line).toContain('…[truncated]');
    expect(line).not.toContain(PHRASE_UNSHOWABLE);
  });

  it('the claim token never prints', async () => {
    const out = await render(
      baseRun({
        in_progress_steps: ['work'],
        claims: {
          work: claim({ holder: { by: 'prog@host', by_source: 'derived', channel: 'agent' } }),
        },
      }),
    );
    expect(out).not.toContain('t-never-printed');
  });
});

describe('the attempt line — "Taken by" for work, "Question opened through" for a question', () => {
  const DRIVEN = { by: 'prog@host', by_source: 'derived', channel: 'agent' };

  it('a non-gate step: "Taken by"', async () => {
    const out = await render(
      baseRun({ completed_steps: ['work'], evidence: [exec('work', { driven_by: DRIVEN })] }),
    );
    expect(out).toContain('Taken by: prog@host (from the OS user, via agent)');
    expect(out).not.toContain('Question opened through');
  });

  it('a gate step — open or answered: "Question opened through" (control: its sibling still says "Taken by")', async () => {
    for (const answered of [false, true]) {
      const out = await render(
        baseRun({
          completed_steps: answered ? ['confirm', 'work'] : ['work'],
          in_progress_steps: answered ? [] : ['confirm'],
          run_phase: answered ? 'running' : 'gate_waiting',
          ...(answered
            ? {}
            : {
                pending_gate: {
                  gate_id: 'g-1',
                  step_name: 'confirm',
                  choices: ['approve', 'reject'],
                  opened_at: ago(60_000),
                },
              }),
          evidence: [
            exec('work', { driven_by: DRIVEN }),
            exec('confirm', { driven_by: { ...DRIVEN, by: 'asker@host' } }),
            ...(answered ? [answer('confirm')] : []),
          ],
        }),
      );
      expect(out, `answered=${answered}`).toContain(
        'Question opened through: asker@host (from the OS user, via agent)',
      );
      expect(out).not.toContain('Taken by: asker@host');
      expect(out).toContain('Taken by: prog@host');
    }
  });

  it('an attempt with no recorded name prints NO line for it (the absence word is withheld here)', async () => {
    const out = await render(baseRun({ completed_steps: ['work'], evidence: [exec('work')] }));
    expect(out).not.toContain('Taken by');
    expect(out).not.toContain('no program name was recorded on this step');
  });

  it('an attempt with an unreadable name prints the one phrase and no byte of the value', async () => {
    const out = await render(
      baseRun({
        completed_steps: ['work'],
        evidence: [
          exec('work', { driven_by: { by: `${ESC}[2Jx`, by_source: 'derived', channel: 'a' } }),
        ],
      }),
    );
    expect(out).toContain(`Taken by: ${PHRASE_UNSHOWABLE}`);
    expect(out).not.toContain(ESC);
  });
});

describe('the answer line — the choice, the answerer, the proof in words', () => {
  const answerLine = (out: string): string =>
    out.split('\n').find((l) => l.trim().startsWith('Answer: ')) ?? `<no Answer line:\n${out}>`;
  const withAnswer = (extra: Record<string, unknown>): RunRecord =>
    baseRun({
      completed_steps: ['confirm'],
      evidence: [exec('confirm'), answer('confirm', extra)],
    });

  it.each<[string, Record<string, unknown>, string]>([
    [
      'matched',
      { claim_proof: { proof: 'matched' } },
      'the claim token matched the reply that opened this question',
    ],
    [
      'absent (door-neutral)',
      { claim_proof: { proof: 'absent' } },
      "no claim token passed (a token is passed only from the conversation that opened the question — by Realm's MCP answer tool, or by the form sent by the call that opened it — or by a program that calls the library with it)",
    ],
    [
      'mismatch',
      { claim_proof: { proof: 'mismatch' } },
      "the claim token passed is not this question's",
    ],
    [
      'unverifiable / no_claim',
      { claim_proof: { proof: 'unverifiable', cause: 'no_claim' } },
      'the claim token could not be checked — no claim on this record',
    ],
    [
      'unverifiable / claim_has_no_token',
      { claim_proof: { proof: 'unverifiable', cause: 'claim_has_no_token' } },
      'the claim token could not be checked — the claim has no token',
    ],
    [
      'unverifiable / store_keeps_no_claims',
      { claim_proof: { proof: 'unverifiable', cause: 'store_keeps_no_claims' } },
      'the claim token could not be checked — this store keeps no claims',
    ],
    [
      'spent / answered',
      { claim_proof: { proof: 'spent', cause: 'answered' } },
      'the claim token could not be checked — already settled by an earlier answer',
    ],
    [
      'spent / expired',
      { claim_proof: { proof: 'spent', cause: 'expired' } },
      'the claim token could not be checked — already settled by its expiry',
    ],
    ['no verdict recorded', {}, 'no claim token recorded'],
    // (The expiry's answer line has no proof part since the review correction C2 — see below.)
    [
      'an unreadable verdict',
      { claim_proof: { proof: 'not-a-verdict' } },
      'the claim token proof recorded cannot be read',
    ],
  ])('token: %s', async (_label, extra, phrase) => {
    const line = answerLine(await render(withAnswer(extra)));
    // (a) red when the phrase changes, or the verdict word leaks instead of words, or `token:` comes
    //     back before it (#729 PR-3 correction 1, D-14); (b) prints it.
    expect(line.endsWith(` · ${phrase}`)).toBe(true);
    expect(line).not.toMatch(/\bunverifiable\b|\bmismatch\b|\bspent\b/);
  });

  it('the answerer: a stated name is labelled "as stated, not verified"', async () => {
    expect(answerLine(await render(withAnswer({ responded_by: 'alice' })))).toContain(
      `Answer: approve · answered by "alice" (as stated) · how it arrived was not recorded · ${GIVEN} · no claim token recorded`,
    );
  });

  it('the answerer: none given ⇒ "(not stated)"; an empty or whitespace-only stored name reads the same, never as a blank name', async () => {
    for (const responded_by of [undefined, '', '   ']) {
      const extra = responded_by === undefined ? {} : { responded_by };
      expect(answerLine(await render(withAnswer(extra)))).toContain(
        `answered by (not stated) · how it arrived was not recorded · ${GIVEN} · no claim token recorded`,
      );
    }
  });

  it('the answerer: an escape sequence prints the ONE phrase with NO outer parentheses, and no byte of the value', async () => {
    const out = await render(withAnswer({ responded_by: `${ESC}[2Jevil` }));
    expect(answerLine(out)).toContain(
      `answered by ${PHRASE_UNSHOWABLE} · how it arrived was not recorded · ${GIVEN} · no claim token recorded`,
    );
    expect(out).not.toContain(ESC);
    expect(out).not.toContain('evil');
  });

  it('the answerer: an over-long stored name is shown capped with the marker', async () => {
    const line = answerLine(await render(withAnswer({ responded_by: 'n'.repeat(300) })));
    expect(line).toContain(`"${'n'.repeat(200)}…[truncated]" (as stated)`);
  });

  it('one answer, one line — the common gate step (one execution entry, then its answer) prints its answer', async () => {
    const out = await render(withAnswer({ responded_by: 'alice' }));
    expect(out.split('\n').filter((l) => l.trim().startsWith('Answer: '))).toHaveLength(1);
  });

  it('one answer, one line — the multi-attempt and the answer-only layouts print the choice on the `Answer:` line only', async () => {
    const multi = await render(
      baseRun({
        completed_steps: ['confirm'],
        evidence: [exec('confirm', { status: 'error' }), exec('confirm'), answer('confirm')],
      }),
    );
    // (a) red when a `Choice:` line prints beside the `Answer:` line that carries the same choice
    //     (the walk's "said twice"); (b) prints the screen.
    expect(multi).not.toContain('Choice:');
    expect(multi).toContain('Answer: approve');
    const answerOnly = await render(
      baseRun({ completed_steps: ['confirm'], evidence: [answer('confirm')] }),
    );
    expect(answerOnly).not.toContain('Choice:');
    expect(answerOnly).toContain('Answer: approve');
  });
});

describe('CLAIM_TOKEN_ONE_DOOR — `realm run list` never prints the token either', () => {
  it('plain and --stuck, for a run waiting at a gate whose claim holds a token', async () => {
    const run = baseRun({
      run_phase: 'gate_waiting',
      in_progress_steps: ['confirm'],
      claims: {
        confirm: {
          deadline: null,
          token: 't-never-printed',
          since: ago(60_000),
          holder: { by: 'prog@host', by_source: 'derived', channel: 'agent' },
        },
      },
      pending_gate: {
        gate_id: 'g-1',
        step_name: 'confirm',
        choices: ['approve', 'reject'],
        opened_at: ago(60_000),
      },
    });
    const plain = await listRuns(undefined, makeStore(run));
    // (a) red when a listing starts printing the claim; (b) prints the listing.
    expect(plain).toContain(run.id);
    expect(plain).not.toContain('t-never-printed');
    expect(await listRuns(undefined, makeStore(run), undefined, true)).not.toContain(
      't-never-printed',
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Issue #625, PR-H review correction (C1, C2, C7)
// ---------------------------------------------------------------------------------------------

describe('review correction C1 — each answer is printed ONCE, whatever the layout', () => {
  /** Every `Answer:` line of the output, whole lines. */
  const answerLines = (out: string): string[] =>
    out.split('\n').filter((l) => /^\s*Answer: /.test(l));
  const LINE = `     Answer: approve · answered by (not stated) · how it arrived was not recorded · ${GIVEN} · no claim token recorded`;
  const LINE_BOB = `     Answer: approve · answered by "bob" (as stated) · how it arrived was not recorded · ${GIVEN} · no claim token recorded`;
  const layout = (evidence: Record<string, unknown>[]): RunRecord =>
    baseRun({ completed_steps: ['confirm'], evidence });

  it.each<[string, Record<string, unknown>[], string[]]>([
    ['execution then answer', [exec('confirm'), answer('confirm')], [LINE]],
    ['answer only', [answer('confirm')], [LINE]],
    ['answer then execution', [answer('confirm'), exec('confirm')], [LINE]],
    [
      'two attempts then an answer',
      [exec('confirm', { status: 'error' }), exec('confirm'), answer('confirm')],
      [LINE],
    ],
    [
      'two answers (execution first)',
      [exec('confirm'), answer('confirm'), answer('confirm', { responded_by: 'bob' })],
      [LINE, LINE_BOB],
    ],
    [
      'two answers (answer first)',
      [answer('confirm'), answer('confirm', { responded_by: 'bob' })],
      [LINE, LINE_BOB],
    ],
  ])('%s', async (_label, evidence, expected) => {
    // (a) red when a layout prints an answer twice (the trailing loop runs for an answer-first
    //     step) or drops one; (b) prints the Answer lines found.
    expect(answerLines(await render(layout(evidence)))).toEqual(expected);
  });
});

describe('review correction C2 — an answer the gate’s expiry wrote reads as no answer in time (C147)', () => {
  const answerLine = (out: string): string =>
    out.split('\n').find((l) => l.trim().startsWith('Answer: ')) ?? `<no Answer line:\n${out}>`;
  const expiryRun = (extra: Record<string, unknown>): RunRecord =>
    baseRun({
      completed_steps: ['confirm'],
      evidence: [exec('confirm'), answer('confirm', extra)],
    });

  it("expired_default: `Answer: hold · settled by the gate's expiry (no answer in time)` — no answerer, no proof", async () => {
    const out = await render(
      expiryRun({
        responded_by: 'timeout',
        resolution: 'expired_default',
        input_summary: { choice: 'hold' },
        output_summary: { choice: 'hold' },
      }),
    );
    // (a) red when the expiry's literal `timeout` is read as a stated name again, or the line gains
    //     an answerer or proof part; (b) prints the line.
    expect(answerLine(out)).toBe(
      "     Answer: hold · settled by the gate's expiry (no answer in time)",
    );
    expect(out).not.toContain('answered by timeout');
  });

  // An `on_expiry: abort` expiry answers nothing and settles nothing: the run ends and the step is
  // skipped (`gate_expired`). Its entry is not an answer, so no `Answer:` line — but the step still
  // opened a question, so its attempt keeps the question verb.
  const abortEntry = {
    responded_by: 'timeout',
    resolution: 'expired_abort',
    input_summary: {},
    output_summary: { gate_expired: true, disposition: 'abort' },
  };
  const abortRun = (evidence: Record<string, unknown>[]): RunRecord =>
    baseRun({
      run_phase: 'aborted',
      terminal_state: true,
      skipped_steps: ['confirm'],
      skip_details: { confirm: { kind: 'gate_expired', gate_id: 'g-1' } },
      evidence,
    });

  it('expired_abort: no `Answer:` line at all; the attempt still reads `Question opened through:`', async () => {
    const out = await render(
      abortRun([
        exec('confirm', {
          driven_by: { by: 'asker@host', by_source: 'derived', channel: 'agent' },
        }),
        answer('confirm', abortEntry),
      ]),
    );
    // (a) red when the abort expiry's entry is composed as an answer again, or when the question
    //     verb is keyed on answers instead of the step's gate entries; (b) prints the screen.
    expect(out.split('\n').filter((l) => l.trim().startsWith('Answer: '))).toEqual([]);
    expect(out).not.toContain('settled by the gate');
    expect(out).toContain('Question opened through: asker@host (from the OS user, via agent)');
    expect(out).not.toContain('Taken by: asker@host');
  });

  it('expired_abort on a multi-attempt step: the abort entry prints nothing; the answer after it prints once', async () => {
    const out = await render(
      abortRun([
        exec('confirm', { status: 'failure' }),
        exec('confirm'),
        answer('confirm', abortEntry),
        answer('confirm', {
          input_summary: { choice: 'reject' },
          output_summary: { choice: 'reject' },
          responded_by: 'bob',
        }),
      ]),
    );
    // (a) red when the answers pair with every gate entry by position (the abort entry would take
    //     bob's answer), or when a gate entry prints its own `Output:` again; (b) prints the lines.
    const lines = out.split('\n');
    const from = lines.findIndex((l) => l.startsWith('  1. confirm'));
    expect(lines.slice(from).filter((l) => /^ {5}(Choice|Answer|Output|Message):/.test(l))).toEqual(
      [
        '     Output: {}',
        `     Answer: reject · answered by "bob" (as stated) · how it arrived was not recorded · ${GIVEN} · no claim token recorded`,
      ],
    );
  });

  it('(control) a caller who STATES `timeout` as its own name, with no resolution, is still a stated name', async () => {
    const out = await render(expiryRun({ responded_by: 'timeout' }));
    // (a) red when the reading keys on the literal `timeout` instead of `resolution`; (b) prints it.
    expect(answerLine(out)).toBe(
      `     Answer: approve · answered by "timeout" (as stated) · how it arrived was not recorded · ${GIVEN} · no claim token recorded`,
    );
  });
});

describe('review correction C7 — "Question opened through" only under the attempt that opened the question', () => {
  it('a REAL run: an auto gate step with retry whose handler fails once ⇒ `Taken by:` under attempt 1, `Question opened through:` under attempt 2', async () => {
    const { ExtensionRegistry, executeStep, WorkflowError } = await import('@sensigo/realm');
    const h = await makeTempHome();
    try {
      const store = h.home.runStore;
      let calls = 0;
      const registry = new ExtensionRegistry();
      registry.register('handler', 'flaky', {
        id: 'flaky',
        execute: async () => {
          calls += 1;
          if (calls === 1) {
            throw new WorkflowError('the service was busy', {
              code: 'SERVICE_RATE_LIMITED',
              category: 'SERVICE',
              agentAction: 'wait_and_proceed',
              retryable: true,
            });
          }
          return { data: { ok: true } };
        },
      });
      const definition = {
        id: 'c7-wf',
        name: 'c7',
        version: 1,
        steps: {
          confirm: {
            description: 'Confirm',
            execution: 'auto' as const,
            trust: 'human_confirmed' as const,
            depends_on: [],
            handler: 'flaky',
            retry: { max_attempts: 2 },
            gate: { choices: ['approve', 'reject'] },
          },
        },
      };
      const { record: run } = await store.create({
        workflowId: 'c7-wf',
        workflowVersion: 1,
        params: {},
      });
      const reply = await executeStep(store, definition, {
        runId: run.id,
        command: 'confirm',
        input: {},
        dispatcher: async () => {
          throw new Error('fixture: the handler runs, never the dispatcher');
        },
        registry,
        driver: { by: 'prog@host', by_source: 'derived', channel: 'agent' },
      });
      // The run really retried, and the question really opened on the second attempt.
      expect(calls).toBe(2);
      expect(reply.status).toBe('confirm_required');
      const out = await inspectRun(run.id, store, workflowStore);
      const lines = out.split('\n');
      const a1 = lines.findIndex((l) => l.includes('(attempt 1/2)'));
      const a2 = lines.findIndex((l) => l.includes('(attempt 2/2)'));
      // (a) red when every attempt of a question step is labelled "Question opened through";
      //     (b) prints the two lines under the attempts.
      // #828 unit 3a-i: each attempt's `Code:` line (a host's handler) sits right under its row.
      const code = expect.stringMatching(
        /^ {7}Code: code registered by the program hosting Realm \(code text sha256 [0-9a-f]{12}\)$/,
      );
      expect([lines[a1 + 1], lines[a1 + 2], lines[a2 + 1], lines[a2 + 2]]).toEqual([
        code,
        '       Taken by: prog@host (from the OS user, via agent)',
        code,
        '       Question opened through: prog@host (from the OS user, via agent)',
      ]);
    } finally {
      await h.cleanup();
    }
  });
});

describe("walk 2 — every layout: the question, then the answer; the step's output once; an abort expiry prints nothing", () => {
  const LINE = `     Answer: approve · answered by (not stated) · how it arrived was not recorded · ${GIVEN} · no claim token recorded`;
  const ASKED = '     Message:  "Ship it?"';
  // Every gate entry here carries the question's text, so a `Message:` line has something to print.
  const ans = (extra: Record<string, unknown> = {}) =>
    answer('confirm', { gate_message: 'Ship it?', ...extra });
  const abort = ans({
    responded_by: 'timeout',
    resolution: 'expired_abort',
    input_summary: {},
    output_summary: { gate_expired: true, disposition: 'abort' },
  });
  /** The step's lines that say what it was given, produced, chose or was asked — in order. */
  const contentLines = (out: string): string[] => {
    const lines = out.split('\n');
    const from = lines.findIndex((l) => l.startsWith('  1. confirm'));
    return lines.slice(from).filter((l) => /^ {5}(Input|Output|Message|Choice|Answer):/.test(l));
  };
  const failed = exec('confirm', { status: 'error' });

  it.each<[string, Record<string, unknown>[], string[]]>([
    [
      'execution then answer',
      [exec('confirm'), ans()],
      ['     Input:  {}', '     Output: {}', ASKED, LINE],
    ],
    ['answer only', [ans()], [ASKED, LINE]],
    [
      'answer only, with the step output the person was shown',
      [ans({ output_summary: { draft: 'hello', choice: 'approve' } })],
      ['     Output: {"draft":"hello"}', ASKED, LINE],
    ],
    [
      'two attempts then an answer',
      [failed, exec('confirm'), ans()],
      ['     Input:  {}', '     Output: {}', ASKED, LINE],
    ],
    [
      'one attempt then an abort expiry',
      [exec('confirm'), abort],
      ['     Input:  {}', '     Output: {}'],
    ],
    ['answer-only shape, but the entry is an abort expiry', [abort], []],
    [
      'two attempts then an abort expiry',
      [failed, exec('confirm'), abort],
      ['     Input:  {}', '     Output: {}'],
    ],
    [
      'two attempts, an abort expiry, then an answer',
      [failed, exec('confirm'), abort, ans({ gate_message: 'Ship it now?' })],
      ['     Input:  {}', '     Output: {}', '     Message:  "Ship it now?"', LINE],
    ],
    [
      'two answers, the second with no message',
      [exec('confirm'), ans(), answer('confirm', { responded_by: 'bob' })],
      [
        '     Input:  {}',
        '     Output: {}',
        ASKED,
        LINE,
        `     Answer: approve · answered by "bob" (as stated) · how it arrived was not recorded · ${GIVEN} · no claim token recorded`,
      ],
    ],
  ])('%s', async (_label, evidence, expected) => {
    const out = await render(baseRun({ completed_steps: ['confirm'], evidence }));
    // (a) red when a gate entry prints its own `Output:`/`Choice:` lines again (the choice twice; an
    //     `Output:` that reads as the last attempt's), when the question stops printing before its
    //     answer, when a message pairs with the wrong answer, or when the abort expiry prints on one
    //     layout and not another; (b) prints the step's lines.
    expect(contentLines(out)).toEqual(expected);
    expect(out).not.toContain('"gate_expired":true');
  });

  it('each layout prints the choice exactly once in the whole step', async () => {
    for (const evidence of [[ans()], [exec('confirm'), ans()], [failed, exec('confirm'), ans()]]) {
      const out = await render(baseRun({ completed_steps: ['confirm'], evidence }));
      const lines = out.split('\n');
      const block = lines.slice(lines.findIndex((l) => l.startsWith('  1. confirm'))).join('\n');
      // (a) red when the entry's `Output: {"choice":"approve"}` prints beside the `Answer:` line;
      //     (b) prints the block.
      expect(block.match(/approve/g), block).toHaveLength(1);
    }
  });

  it('a question carrying a newline or a control character stays on ONE line', async () => {
    const out = await render(
      baseRun({
        completed_steps: ['confirm'],
        evidence: [
          exec('confirm'),
          ans({ gate_message: 'Ship it?\nPhase: completed\u001b[2J\u009b31m\u007f' }),
        ],
      }),
    );
    // (a) red when the question is printed raw (a forged `Phase:` line, a terminal escape) or when
    //     a character of the house's control set U+007F–U+009F (which JSON quoting leaves raw)
    //     reaches the screen; (b) prints the screen.
    expect(out).toContain(
      '     Message:  "Ship it?\\nPhase: completed\\u001b[2J\\u009b31m\\u007f"',
    );
    expect(out.split('\n').filter((l) => l.startsWith('Phase: '))).toHaveLength(1);
    // No byte of the control set on the screen, other than the newlines between lines.
    const controls = [...out].filter((ch) => {
      const c = ch.charCodeAt(0);
      return (c < 0x20 && c !== 0x0a) || (c >= 0x7f && c <= 0x9f);
    });
    expect(controls).toEqual([]);
  });
});
