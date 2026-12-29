// step-diagnostics-disclosure-parity.test.ts — issue #600 PR 1a (D7): every field of
// `StepDiagnostics` must reach an operator through `realm run inspect`, or carry a written reason
// why it does not.
//
// Same guard, same reasoning, as the `SealedBy` and `DriveFailureRecord` siblings: a field that
// ships with no read surface is invisible, and nothing — not the type system, not any hand-written
// render cell — can see "we added a field and forgot to show it". The
// `satisfies Record<keyof StepDiagnostics, DisclosureRoute>` below is the trigger: add a field to
// `StepDiagnostics` and this file stops compiling until someone routes it.
//
// ⚠ THIS GUARD MINTS A CONVENTION ITS SIBLINGS DO NOT HAVE: a NAMED WAIVER SET. The other four
// disclosure guards assert `waived === []` ("v1 waives NOTHING"). Three of this record's fields
// genuinely reach operators by another route, so waiving them is correct and each waiver states
// where. A waiver with an empty reason fails below, so the set cannot grow silently.
//
// THE MCP HALF now has its own guard: `cost-view-disclosure-parity.test.ts` (this package and
// mcp-server) covers `CostView`/`CostFigure`/`AttemptView`/`StepView`/`CostUnrecordedCause` on
// BOTH `realm run inspect` and `get_run_state`'s `include_steps` — this file's `cache` row proves
// the segment reaches the screen at all; the composed view's own fields are that guard's job.
import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import type { PriceSource, RunRecord, StepDiagnostics, UsageRecord } from '@sensigo/realm';
import { inspectRun } from './inspect.js';
import { snap, neverPurges, scanning } from '../test-support/snapshot-double.js';

type DisclosureRoute =
  | {
      surface: 'rendered';
      // Two rendered outputs, because one fixture cannot discriminate every field. `out` is the
      // CONFORMING shape (a real Anthropic response: every cache key present). `partial` is the
      // non-conforming one a third-party `--provider-module` can produce — no total, one write
      // spelling. A field whose only render arm needs the second shape asserts against `partial`,
      // so its probe cannot be satisfied by a clause another field produced. Issue #600 PR 2 adds
      // `mismatch`: a request that asked for 1 hour, part of whose write was kept for 5 minutes,
      // carrying every request fact — the only shape on which the lifetime split has text of its
      // own. Caching 3-B adds `split`: an OpenAI drive to a custom endpoint whose requests carry the
      // split's facts — the cache key, then the endpoint's refusal of it. Gap 2, unit (ii-b1), adds
      // `failed`: a step that took its failure path after a failed model request, the only shape on
      // which inspect prints a failure line, where the kind shows.
      probe: (
        out: string,
        partial: string,
        mismatch: string,
        split: string,
        failed: string,
      ) => void;
    }
  | { surface: 'waived'; reason: string };

const DIAG: StepDiagnostics = {
  input_token_estimate: 32,
  precondition_trace: [],
  validation_rejections: 3,
  settled_by_default: true,
  structured_output: { requested: true, sent: false, downgrade_reason: 'provider_unsupported' },
  cache: {
    state: 'engaged',
    basis: 'provider_reported',
    requests: [
      {
        request_index: 0,
        request_start: '2026-01-01T00:00:00.000Z',
        prompt_tokens: 1200,
        uncached_input_tokens: 50,
        cache_read_input_tokens: 1150,
        // Both cache keys are REQUIRED on Anthropic's usage block (`number | null` in the installed
        // SDK type) and an uncached direction reports 0 — the docs' own test for "was this cached?"
        // is that BOTH read 0. Omitting the write key made this fixture describe a response the API
        // never sends, and the render then had to invent `wrote 0` to satisfy the probe below.
        cache_creation_input_tokens: 0,
        // issue #600 PR 1b (#611): output tokens now render on the STEP line too — this is the
        // fixture's only reporting request, so it discriminates the `output_tokens` row below.
        output_tokens: 15,
      },
    ],
  },
  guard_conditions: [
    { condition: 'steps.classify.output.ok', resolved_value: 'fake-guard-value', passed: false },
    { condition: 'steps.classify.output.n > 1', resolved_value: 3, passed: true },
  ],
};

const STEP_DIAGNOSTICS_DISCLOSURE = {
  input_token_estimate: {
    surface: 'rendered',
    probe: (out) => expect(out).toContain('~32 tokens (estimate, step input)'),
  },
  precondition_trace: {
    surface: 'rendered',
    probe: (out) => expect(out).toContain('no preconditions'),
  },
  cache: {
    surface: 'rendered',
    // The sub-fields are D6's obligation, not this guard's: a `keyof` guard sees top-level keys
    // only, so `state`/`basis`/`requests` are covered by D6's five branch cells in
    // `inspect-cache-render.test.ts`. This probe proves the segment reaches the screen at all,
    // carrying both the measured prompt size and the provenance word.
    probe: (out) => {
      expect(out).toContain('1200 prompt tokens (measured, first request)');
      // issue #600 PR 1b: every request in this fixture reported the prompt, so the cache clause
      // carries `included in the prompt` — the D2 truth rule fires here, not just in the render
      // suite that names it.
      expect(out).toContain(
        'cache: read 1150, wrote 0 (included in the prompt; provider-reported, 1 request)',
      );
    },
  },
  validation_rejections: {
    surface: 'waived',
    reason:
      'Persisted and reaching NO operator surface. Its readers are the engine (the exhaustion ' +
      'threshold) and `buildSettlementNamespace`, i.e. workflow AUTHORS via `$settlement` — not ' +
      'an operator on a screen. Rendering it would be new disclosure, not parity.',
  },
  // Gap 2, unit (ii-b1): inspect's line under `Failed:` names the kind between `stopped:` and
  // `next:` (unit (ii-a) waived it; workflow authors still read it through `$settlement`).
  failure_kind: {
    surface: 'rendered',
    probe: (_out, _partial, _mismatch, _split, failed) =>
      expect(failed).toContain(
        '  classify: MODEL_REQUEST_FAILED (SERVICE) — stopped: non_retryable; kind: permanent; next: report_to_user (attempt 1) — Anthropic 400: messages: bad (fake)',
      ),
  },
  settled_by_default: {
    surface: 'waived',
    reason:
      'Disclosed at RUN level as `defaulted_steps` (#232), not per step. The operator learns which ' +
      'steps fell back to a default from that list; a per-step repeat is redundant, not missing.',
  },
  structured_output: {
    surface: 'waived',
    reason:
      'Reaches operators through the #316 `structured_output_downgraded` run-health finding, which ' +
      'names the affected steps. The per-step record is the finding’s evidence, not its surface.',
  },
  guard_conditions: {
    surface: 'rendered',
    // #729 PR-3 correction 1 (F28): a guard step's `Diagnostics:` line names each condition, whether
    // it passed and its value (escaped and bounded) — moved here from the guard's `output_summary`
    // by #729 PR-3 (D12).
    probe: (out) =>
      expect(out).toContain(
        `guard: steps.classify.output.ok → failed ("fake-guard-value"), steps.classify.output.n > 1 → passed (3)`,
      ),
  },
} satisfies Record<keyof StepDiagnostics, DisclosureRoute>;

const run = {
  id: 'run_diag1',
  workflow_id: 'wf',
  workflow_version: 1,
  completed_steps: ['classify'],
  in_progress_steps: [],
  failed_steps: [],
  skipped_steps: [],
  run_phase: 'completed',
  version: 1,
  params: {},
  evidence: [
    {
      step_id: 'classify',
      status: 'success',
      started_at: '2026-01-01T00:00:00.000Z',
      completed_at: '2026-01-01T00:00:01.000Z',
      duration_ms: 1000,
      input_summary: {},
      output_summary: {},
      evidence_hash: 'h',
      diagnostics: DIAG,
    },
  ],
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  terminal_state: true,
} as unknown as RunRecord;

const store = { get: async () => snap(run), scan: scanning(() => [run]) } as never;

// The NON-CONFORMING shape, and the only fixture that can discriminate three of the rows below: a
// record with no total at all (so the uncached fallback arm is the one that fires) whose single
// write figure is spelled `cache_write_tokens` (OpenAI's name, optional on that provider), and with
// the read direction unreported (so the classifier lands on `partially_observed`). Nothing invents
// a zero anywhere in it — that is the point.
const partialRun = {
  ...(run as unknown as RunRecord),
  id: 'run_diag2',
  evidence: [
    {
      ...(run as unknown as RunRecord).evidence[0]!,
      diagnostics: {
        ...DIAG,
        cache: {
          state: 'partially_observed',
          basis: 'provider_reported',
          requests: [
            {
              request_index: 0,
              request_start: '2026-01-01T00:00:00.000Z',
              uncached_input_tokens: 90,
              cache_write_tokens: 77,
            },
          ],
        },
      },
    },
  ],
} as unknown as RunRecord;
const partialStore = {
  get: async () => snap(partialRun),
  scan: scanning(() => [partialRun]),
  ...neverPurges,
} as never;

// issue #600 PR 2 — the MISMATCH shape: one request that asked for 1 hour (sent as `ttl`, stated on
// realm listen — a drive `realm listen --prompt-cache auto` started, whose gaps chose 1 hour: the
// lifetime unit's `cache_auto`) and whose write was kept for 5 minutes: a 5-minute split above 0,
// matching
// `cache_creation_input_tokens`, and every request fact set. `DIAG` cannot show the split: its only
// write figure is 0, and its `wrote 0` probe above is the discriminating one.
const mismatchRun = {
  ...(run as unknown as RunRecord),
  id: 'run_diag3',
  evidence: [
    {
      ...(run as unknown as RunRecord).evidence[0]!,
      diagnostics: {
        ...DIAG,
        cache: {
          state: 'write_only',
          basis: 'provider_reported',
          requests: [
            {
              request_index: 0,
              request_start: '2026-01-01T00:00:00.000Z',
              prompt_tokens: 900,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 64,
              cache_creation: { ephemeral_5m_input_tokens: 64, ephemeral_1h_input_tokens: 0 },
              model: 'claude-x-20260101',
              cache_requested: 'lifetime',
              cache_lifetime_s: 3600,
              cache_ttl_sent: true,
              cache_requested_source: 'stated',
              cache_requested_by: 'realm listen',
              cache_auto: { basis: 'step_gaps', gaps_s: [420, 720] },
              provider: 'anthropic',
              endpoint: 'custom',
              cache_split_offered: true,
              // issue #600 caching PR P: a priced request needs its output count.
              output_tokens: 3,
            },
          ],
        },
      },
    },
  ],
} as unknown as RunRecord;
const mismatchStore = {
  get: async () => snap(mismatchRun),
  scan: scanning(() => [mismatchRun]),
  ...neverPurges,
} as never;
// caching 3-B (A6) — the SPLIT shape: an OpenAI drive to a custom endpoint whose setting was stated.
// Its first request carried the cache key; a later one was answered 400 naming `prompt_cache_key`,
// was sent again without it, and that worked, so the refusal is on that request's record. Each
// carries the split's facts (fake digests).
const SPLIT_FACTS = {
  provider: 'openai',
  endpoint: 'custom',
  cache_requested: 'provider_rules',
  cache_requested_source: 'stated',
  cache_requested_by: 'realm agent',
  prompt_tokens: 900,
  output_tokens: 5,
  prefix_sha256: 'a'.repeat(64),
  prefix_chars: 48,
  prefix_parts: { system: 'b'.repeat(64), prompt: 'a'.repeat(64) },
  request_strict_sent: false,
};
/** Gap 1, unit B: the texts the split shape's first request kept, and their digests as sent. */
const SPLIT_SYSTEM = 'A fake system text for the split shape.';
const SPLIT_PROMPT = 'A fake prompt.';
const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const splitRun = {
  ...(run as unknown as RunRecord),
  id: 'run_diag4',
  evidence: [
    {
      ...(run as unknown as RunRecord).evidence[0]!,
      model_text: {
        recorded: true,
        messages: [
          { role: 'system', text: SPLIT_SYSTEM },
          { role: 'user', text: SPLIT_PROMPT },
          { role: 'assistant', text: '{"answer":"fake"}' },
        ],
        tools: [],
        requests: [{ request_id: 'req-split-1', sent: [0, 1], reply: [2] }],
      },
      diagnostics: {
        ...DIAG,
        cache: {
          state: 'never_engaged',
          basis: 'provider_reported',
          requests: [
            {
              request_index: 0,
              request_start: '2026-01-01T00:00:00.000Z',
              ...SPLIT_FACTS,
              cache_marked: ['key'],
              cache_key_sent: true,
              request_id: 'req-split-1',
              prefix_parts: { system: sha256(SPLIT_SYSTEM), prompt: sha256(SPLIT_PROMPT) },
            },
            {
              request_index: 1,
              request_start: '2026-01-01T00:00:01.000Z',
              ...SPLIT_FACTS,
              cache_controls_rejected: {
                status: 400,
                dropped: ['cache_fields'],
                proven: 'cache_fields',
                fields: ['prompt_cache_key'],
              },
            },
          ],
        },
      },
    },
  ],
} as unknown as RunRecord;
const splitStore = {
  get: async () => snap(splitRun),
  scan: scanning(() => [splitRun]),
  ...neverPurges,
} as never;

// Gap 2, unit (ii-b1) — the FAILED shape: `classify` took its failure path after a failed model
// request, so its entry carries the failure's words and `diagnostics.failure_kind`, as
// `executeChain`'s `modelFailure` writes them.
const failedRun = {
  ...(run as unknown as RunRecord),
  id: 'run_diag5',
  completed_steps: [],
  failed_steps: ['classify'],
  run_phase: 'failed',
  evidence: [
    {
      ...(run as unknown as RunRecord).evidence[0]!,
      status: 'error',
      error: 'Anthropic 400: messages: bad (fake)',
      error_code: 'MODEL_REQUEST_FAILED',
      error_category: 'SERVICE',
      stop_reason: 'non_retryable',
      agent_action: 'report_to_user',
      attempt: 1,
      diagnostics: { ...DIAG, failure_kind: 'permanent' },
    },
  ],
} as unknown as RunRecord;
const failedStore = {
  get: async () => snap(failedRun),
  scan: scanning(() => [failedRun]),
  ...neverPurges,
} as never;

const workflowStore = {
  get: async () => {
    throw new Error('not registered');
  },
  register: async () => {},
  list: async () => [],
} as never;

// issue #600 caching PR P: a fake shaped like the list adapter — it names the provider it was asked
// for and notes a custom endpoint — so the recorded `provider` and `endpoint` reach the screen
// through the money's source part (`priced as anthropic's claude-x`; the endpoint note).
const ECHO_PRICES: PriceSource = {
  price: (input) => ({
    priced: { total: 0.5, uncached_counterfactual: 0.5 },
    priced_by: {
      source_class: 'price_list',
      source_ref: '@pydantic/genai-prices',
      version: '0.1.12',
      matched_model: input.model.replace(/-\d{8}$/, ''),
      ...(input.provider !== undefined ? { matched_provider: input.provider } : {}),
      date_basis: 'current',
      ...(input.endpoint === 'custom'
        ? { endpoint_note: 'list price, your endpoint may bill differently' }
        : {}),
    },
  }),
};

describe('#600 PR 1a (D7) — every StepDiagnostics field reaches an inspect reader, or says why not', () => {
  it('runs each field OWN probe against the real rendered output', async () => {
    const out = await inspectRun('run_diag1', store, workflowStore, { verbose: true });
    const partial = await inspectRun('run_diag2', partialStore, workflowStore, { verbose: true });
    const mismatch = await inspectRun('run_diag3', mismatchStore, workflowStore, {
      verbose: true,
      priceSource: ECHO_PRICES,
    });
    const split = await inspectRun('run_diag4', splitStore, workflowStore, { verbose: true });
    const failed = await inspectRun('run_diag5', failedStore, workflowStore, { verbose: true });
    for (const [field, route] of Object.entries(STEP_DIAGNOSTICS_DISCLOSURE) as Array<
      [string, DisclosureRoute]
    >) {
      if (route.surface === 'rendered') route.probe(out, partial, mismatch, split, failed);
      else
        expect(
          route.reason.trim().length,
          `waiver for '${field}' has an empty reason`,
        ).toBeGreaterThan(0);
    }
  });

  it('the registry covers every field, and the waiver set is exactly the three named above', () => {
    expect(Object.keys(STEP_DIAGNOSTICS_DISCLOSURE).sort()).toEqual([
      'cache',
      'failure_kind',
      'guard_conditions',
      'input_token_estimate',
      'precondition_trace',
      'settled_by_default',
      'structured_output',
      'validation_rejections',
    ]);
    const waived = Object.entries(STEP_DIAGNOSTICS_DISCLOSURE)
      .filter(([, r]) => (r as DisclosureRoute).surface === 'waived')
      .map(([f]) => f)
      .sort();
    // NOT `[]` — see the header. A fourth waiver is a decision someone must make in this file
    // (`guard_conditions` is rendered since #729 PR-3 correction 1, F28; `failure_kind` since gap 2
    // unit (ii-b1), whose unit (ii-a) waived it).
    expect(waived).toEqual(['settled_by_default', 'structured_output', 'validation_rejections']);
  });
});

// ---------------------------------------------------------------------------------------------
// The SAME discipline one level down. `keyof StepDiagnostics` sees `cache` as ONE key, so it is
// structurally blind to the fields inside `UsageRecord` — which is where every number about money
// actually lives. Without this second registry, a counter can be persisted by all three provider
// mappers and rendered nowhere, and no guard in this PR would notice: exactly the defect the
// `cache` field exists to prevent, one level below the guard that prevents it.
// ---------------------------------------------------------------------------------------------
const USAGE_DISCLOSURE = {
  prompt_tokens: {
    surface: 'rendered',
    probe: (out) => expect(out).toContain('1200 prompt tokens (measured, first request)'),
  },
  cache_read_input_tokens: {
    surface: 'rendered',
    probe: (out) => expect(out).toContain('read 1150'),
  },
  cache_creation_input_tokens: {
    surface: 'rendered',
    // Discriminating: this fixture's ONLY write figure. Drop the field and the clause reads
    // `wrote not reported`, so a fabricated zero cannot satisfy this probe either.
    probe: (out) => expect(out).toContain('wrote 0'),
  },
  cache_write_tokens: {
    surface: 'rendered',
    // The alternative SPELLING of the same fact (OpenAI's name), so it can only be discriminated on
    // a fixture where it is the only write figure present. `/wrote \d+/` against the conforming
    // output was VACUOUS — the sibling field's clause satisfied it while this field was absent from
    // the fixture entirely, which is the shape of defect this whole guard exists to catch.
    probe: (_out, partial) => {
      expect(partial).toContain('wrote 77');
      expect(_out).not.toContain('77');
    },
  },
  // issue #600 PR 1b (#611): output tokens now render on the STEP line too — this row was waived
  // only because #611 hadn't shipped yet. Below the FAILED-drive surface's OWN row, unchanged.
  output_tokens: {
    surface: 'rendered',
    probe: (out) => expect(out).toContain('15 output tokens'),
  },
  request_index: {
    surface: 'waived',
    reason:
      'The screen shows the COUNT (`N requests`), taken from the array length. The index exists so ' +
      'a consumer pairing entries after a JSON round-trip never depends on array position — the ' +
      "cost-aware fan-out's duplicate-write detector (its PR-1) reads it. No operator question " +
      "needs a single request's ordinal.",
  },
  request_start: {
    surface: 'waived',
    reason:
      'Per-request timestamps exist for the cadence work: whether a cache stayed warm between calls ' +
      "is answered from these, and that question is the cadence unit's (#675, after #616). No " +
      "operator question today is answered by one request's start time.",
  },
  // issue #600 PR 2: the lifetime split moves from waived to rendered — the one line it changes is
  // the mismatch clause, when a write was kept for another lifetime than the one asked.
  cache_creation: {
    surface: 'rendered',
    probe: (out, _partial, mismatch) => {
      expect(mismatch).toContain(
        '; 64 of the tokens written were kept for 5 minutes, not the 1 hour asked',
      );
      expect(out).not.toContain('of the tokens written were kept for');
    },
  },
  // issue #600 PR 2: the request facts. Each probe reads the mismatch shape, and the conforming
  // shape (which carries none of them) shows none of their words.
  model: {
    surface: 'rendered',
    probe: (out, _partial, mismatch) => {
      expect(mismatch).toContain('| model claude-x-20260101 |');
      expect(out).not.toContain('| model ');
    },
  },
  cache_requested: {
    surface: 'rendered',
    probe: (out, _partial, mismatch) => {
      expect(mismatch).toContain('; asked for 1 hour');
      expect(out).not.toContain('asked for');
    },
  },
  cache_lifetime_s: {
    surface: 'rendered',
    probe: (_out, _partial, mismatch) => expect(mismatch).toContain('asked for 1 hour ('),
  },
  cache_ttl_sent: {
    surface: 'rendered',
    probe: (_out, _partial, mismatch) => expect(mismatch).toContain('(sent as 1 hour; '),
  },
  cache_requested_source: {
    surface: 'rendered',
    probe: (_out, _partial, mismatch) => expect(mismatch).toContain('; stated on '),
  },
  cache_requested_by: {
    surface: 'rendered',
    probe: (_out, _partial, mismatch) =>
      expect(mismatch).toContain('stated on realm listen; auto: '),
  },
  // issue #600 (the lifetime unit): the evidence `auto` chose by, inside the ask's parentheses; the
  // conforming shape (no ask) shows none of it.
  cache_auto: {
    surface: 'rendered',
    probe: (out, _partial, mismatch) => {
      expect(mismatch).toContain(
        // A record with gaps and no prices: the evidence alone (caching 3-M D-3: no price-source clause).
        "; auto: the last 2 gaps between this step's runs were about 7 minutes and 12 minutes)",
      );
      expect(out).not.toContain('auto: ');
    },
  },
  // issue #600 caching PR P: both move to rendered, inside the money's source part.
  provider: {
    surface: 'rendered',
    probe: (out, _partial, mismatch) => {
      expect(mismatch).toContain("; priced as anthropic's claude-x;");
      expect(out).not.toContain('priced as');
    },
  },
  endpoint: {
    surface: 'rendered',
    // The absent arm — a default endpoint, the clause printed without the gateway reason — is
    // `inspect-cost-view.test.ts`'s cell 'the gateway reason of the nothing-cached clause only when a
    // request went to a custom endpoint'.
    probe: (_out, _partial, mismatch) => {
      expect(mismatch).toContain('; list price, your endpoint may bill differently)');
    },
  },
  cache_split_offered: {
    surface: 'waived',
    reason:
      'The change that prices model calls (#600 PR P) keys its lifetime-split precondition on it; ' +
      'on its own it changes no line.',
  },
  uncached_input_tokens: {
    surface: 'rendered',
    // Was waived as "derivable from the three rendered terms" — true only while all three ARE
    // rendered. When the total cannot be derived (a term the provider never reported), this is the
    // one measured input figure left, and withholding it would leave the line with no number at
    // all. So it has its own arm, and the arm names its own limit.
    probe: (_out, partial) =>
      expect(partial).toContain(
        '90 uncached input tokens (measured, first request; whole prompt not reported)',
      ),
  },
  // Gap 1, unit B: `inspect --verbose` names each request by its id, on the line that says what it
  // sent and got back (it was #715 (R)'s waiver).
  request_id: {
    surface: 'rendered',
    probe: (_out, _partial, _mismatch, split) =>
      expect(split).toContain('Request 1 (req-split-1): sent 1, 2; reply 3'),
  },
  // caching 3-B (A6): the split's facts. Four are rendered on the step's cache line (read on the
  // split shape; the conforming shape, which carries none, shows none of their words); three are
  // waived, each with its reason.
  prefix_chars: {
    surface: 'rendered',
    probe: (out, _partial, _mismatch, split) => {
      expect(split).toContain('; cached head: 48 characters (marked: key);');
      expect(out).not.toContain('cached head');
    },
  },
  cache_marked: {
    surface: 'rendered',
    // What carried the key; the request after the refusal carried nothing, so it adds nothing.
    probe: (_out, _partial, _mismatch, split) => {
      expect(split).toContain('cached head: 48 characters (marked: key);');
      expect(split).not.toContain('nothing marked');
    },
  },
  cache_key_sent: {
    surface: 'rendered',
    probe: (out, _partial, _mismatch, split) => {
      expect(split).toContain(
        "asked for nothing but a cache key, a hint (the provider's own caching applies)",
      );
      expect(out).not.toContain('cache key');
    },
  },
  cache_controls_rejected: {
    surface: 'rendered',
    probe: (out, _partial, _mismatch, split) => {
      expect(split).toContain(
        '; the endpoint refused the cache fields (400); sent without them for the rest of the drive — to stop sending them: --prompt-cache off',
      );
      expect(out).not.toContain('refused the cache fields');
    },
  },
  prefix_sha256: {
    surface: 'waived',
    reason: "a digest for 3-M's comparison and the export; never operator words",
  },
  // Gap 1, unit B: `inspect --verbose` checks each request's kept texts against these digests (it
  // was caching 3-B's waiver).
  prefix_parts: {
    surface: 'rendered',
    probe: (_out, _partial, _mismatch, split) =>
      expect(split).toContain(
        'Checked against what was sent: system text matches, prompt matches.',
      ),
  },
  request_strict_sent: {
    surface: 'waived',
    reason:
      "inspect's strict words come from the #311 drop facts; this fact feeds 3-M's comparison and the export",
  },
  reference: {
    surface: 'waived',
    reason:
      "the predecessor of a drive's first request, read by 3-M's comparison (piece A-2): its counts become a miss line's expected count (A-2b1), never words of its own",
  },
  effort: {
    surface: 'waived',
    reason:
      "what the request asked for: the attempt's `Model:` line names it from `model_choice`, and this fact feeds 3-M's comparison",
  },
  request_in_call: {
    surface: 'waived',
    reason:
      "the request's place in its provider call: read by the reference lookup and by 3-M's comparison (piece A-2a); never operator words",
  },
  // caching 3-M (piece B3a): what a request asked Anthropic about a cache miss.
  cache_diagnostics: {
    surface: 'waived',
    reason:
      "No reader renders it yet: piece B3b's `cost.misses` is what the operator reads, and this field is what it reads from.",
  },
  // caching 3-M (piece B1): the provider's answer id.
  response_id: {
    surface: 'waived',
    reason:
      'No reader renders it: B2 will send it back to Anthropic as the earlier message when it asks why a request missed the cache.',
  },
} satisfies Record<keyof UsageRecord, DisclosureRoute>;

describe('#600 PR 1a (D7) — every UsageRecord field reaches an inspect reader, or says why not', () => {
  it('runs each field OWN probe against the real rendered output', async () => {
    const out = await inspectRun('run_diag1', store, workflowStore, { verbose: true });
    const partial = await inspectRun('run_diag2', partialStore, workflowStore, { verbose: true });
    const mismatch = await inspectRun('run_diag3', mismatchStore, workflowStore, {
      verbose: true,
      priceSource: ECHO_PRICES,
    });
    const split = await inspectRun('run_diag4', splitStore, workflowStore, { verbose: true });
    const failed = await inspectRun('run_diag5', failedStore, workflowStore, { verbose: true });
    for (const [field, route] of Object.entries(USAGE_DISCLOSURE) as Array<
      [string, DisclosureRoute]
    >) {
      if (route.surface === 'rendered') route.probe(out, partial, mismatch, split, failed);
      else
        expect(
          route.reason.trim().length,
          `waiver for '${field}' has an empty reason`,
        ).toBeGreaterThan(0);
    }
  });

  it('the registry covers every UsageRecord field, and the waiver set is exactly the ten named above', () => {
    expect(Object.keys(USAGE_DISCLOSURE).sort()).toEqual([
      'cache_auto',
      'cache_controls_rejected',
      'cache_creation',
      'cache_creation_input_tokens',
      'cache_diagnostics',
      'cache_key_sent',
      'cache_lifetime_s',
      'cache_marked',
      'cache_read_input_tokens',
      'cache_requested',
      'cache_requested_by',
      'cache_requested_source',
      'cache_split_offered',
      'cache_ttl_sent',
      'cache_write_tokens',
      'effort',
      'endpoint',
      'model',
      'output_tokens',
      'prefix_chars',
      'prefix_parts',
      'prefix_sha256',
      'prompt_tokens',
      'provider',
      'reference',
      'request_id',
      'request_in_call',
      'request_index',
      'request_start',
      'request_strict_sent',
      'response_id',
      'uncached_input_tokens',
    ]);
    const waived = Object.entries(USAGE_DISCLOSURE)
      .filter(([, r]) => (r as DisclosureRoute).surface === 'waived')
      .map(([f]) => f)
      .sort();
    // The sibling registry above pins its waiver set; without the same assertion HERE a rendered
    // money field could be re-routed to `waived` with a plausible reason and nothing would notice —
    // the probe loop only runs probes for `rendered` entries, so the guard would fall silent about
    // exactly the numbers it exists to guard. A new waiver is a decision someone makes in this
    // file. `output_tokens` moved OUT of this set (issue #600 PR 1b / #611) — it renders now, and
    // `cache_creation` (issue #600 PR 2: the mismatch clause). PR 2 added three waivers, each naming
    // the change that would render it; caching PR P renders `provider` and `endpoint`, and leaves
    // three: `cache_split_offered` (a precondition only) and the two per-request ordinals. #715 (R)
    // makes the fourth decision here: `request_id`, the request's identity, which no reader renders
    // (its row above gives the reason). Caching 3-B makes three more: `prefix_sha256` and
    // `prefix_parts` (digests, never operator words) and `request_strict_sent` (inspect's strict
    // words come from the #311 drop facts), each for 3-M's comparison and the export. Caching 3-M
    // (piece A-1) makes the eighth: `reference`, the copied predecessor A-2's comparison reads.
    // Piece A-1b makes the ninth: `request_in_call`, the request's place in its provider call,
    // which the reference lookup and A-2a's comparison read. Piece B1 makes the tenth:
    // `response_id`, the provider's answer id, which no reader renders until B2 sends it back. Piece
    // B3a makes the eleventh: `cache_diagnostics`, which B3b's `cost.misses` reads for the operator.
    // Gap 1, unit B renders two of them under `--verbose`: `request_id` (each request's line) and
    // `prefix_parts` (the check against what was sent), which leaves nine. The request's `effort` makes
    // ten: the step's `Model:` line says it.
    expect(waived).toEqual([
      'cache_diagnostics',
      'cache_split_offered',
      'effort',
      'prefix_sha256',
      'reference',
      'request_in_call',
      'request_index',
      'request_start',
      'request_strict_sent',
      'response_id',
    ]);
  });
});
