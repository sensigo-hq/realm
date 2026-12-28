// drive-failure-disclosure-parity.test.ts — issue #401: every field of `DriveFailureRecord` must
// reach an operator through `realm run inspect`, or carry a written reason why it does not.
//
// Same guard, same reasoning, as the sealed-by sibling: a provenance field that ships with no read
// surface is invisible, and nothing — not the type system, not any test — can see "we added a
// field and forgot to show it". The `satisfies Record<keyof DriveFailureRecord, …>` below is the
// trigger: add a field and this stops compiling until someone routes it.
//
// v1 waived NOTHING; #715 (b) (02 §D.2) waives the two fields the `drive_failing` finding fences on
// (`evidence_count`, `gate_id`): they are what the run held when the entry was appended, read by the
// finding — not a fact about the failure an operator acts on. Gap 1, unit B: `model_text` renders
// under `--verbose`, so its waiver is gone.
import { describe, it, expect } from 'vitest';
import type { DriveFailureRecord, RunRecord, UsageRecord } from '@sensigo/realm';
import { inspectRun } from './inspect.js';
import { snap, neverPurges, scanning } from '../test-support/snapshot-double.js';

/** A rendered field's probe reads the output without `--verbose` (`out`) and with it (`verbose`). */
type DisclosureRoute =
  | { surface: 'rendered'; probe: (out: string, verbose: string) => void }
  | { surface: 'waived'; reason: string };

const USAGE: UsageRecord[] = [
  {
    request_index: 0,
    request_start: '2026-01-01T00:03:59.000Z',
    prompt_tokens: 1200,
    output_tokens: 40,
    // issue #600 PR 1b (#611): cache traffic on a failed drive's own line — before this PR the
    // failure line showed prompt/output only.
    cache_read_input_tokens: 500,
    cache_creation_input_tokens: 0,
  },
];

const ENTRY: DriveFailureRecord = {
  at: '2026-01-01T00:04:00.000Z',
  step: 'classify',
  provider: 'anthropic',
  error_class: 'api_status',
  message: 'rate limited by upstream',
  attempts_sdk: 3,
  elapsed_ms: 1200,
  declared_per_attempt_ms: 600000,
  derived_ceiling_ms: 1860000,
  last_observed_status: 429,
  retry_after_observed_ms: 30000,
  model_choice: {
    model: 'claude-haiku-5-5',
    vendor: 'anthropic',
    source: 'step',
    wrote: 'anthropic:claude-haiku-5-5',
  },
  usage: USAGE,
  // Gap 1, unit B: the one request the failure covers, which got no answer.
  model_text: {
    recorded: true,
    messages: [
      { role: 'system', text: 'A fake system text.' },
      { role: 'user', text: 'A fake prompt for the parity cell.' },
    ],
    tools: [],
    requests: [{ request_id: null, sent: [0, 1], reply: null }],
  },
};

/**
 * #715 (b) (02 §D.2, MA 3 Amendment 10, MA 1's ruling): why `inspect` does not print the two fence
 * fields — their role, where they ARE visible, and what `inspect` shows instead.
 */
const FENCE_WAIVER =
  "the fence against a stale drive-failure entry (the run's evidence count and open question when the entry was appended), consumed by the drive_failing finding; visible verbatim on the MCP door (get_run_state, so an agent can reason about staleness) and as record fields in `realm run export`; inspect shows the finding itself when the fence holds, and nothing of the fence when it does not";

/**
 * Gap 2, unit (i-b): a second failure, of a step that declares `retry`, carrying its failed tries:
 * inspect lists them as `Failed tries:` and shows Realm's attempt number in its line. `ENTRY`
 * carries none, so its line still shows the model client's `attempts_sdk`.
 */
const ENTRY_TRIES: DriveFailureRecord = {
  at: '2026-01-01T00:05:00.000Z',
  step: 'classify',
  provider: 'anthropic',
  error_class: 'api_status',
  message: 'overloaded upstream',
  attempts_sdk: 1,
  elapsed_ms: 900,
  last_observed_status: 503,
  model_attempts: [
    {
      request: 0,
      kind: 'transient',
      error_class: 'api_status',
      status: 503,
      wait_ms: 500,
      retry_after_ms: null,
    },
    {
      request: 0,
      kind: 'transient',
      error_class: 'api_status',
      status: 503,
      wait_ms: null,
      retry_after_ms: null,
      exhausted_by: 'attempts',
    },
  ],
};

const DRIVE_FAILURE_DISCLOSURE = {
  at: { surface: 'rendered', probe: (out) => expect(out).toContain(ENTRY.at) },
  step: { surface: 'rendered', probe: (out) => expect(out).toContain('classify') },
  provider: { surface: 'rendered', probe: (out) => expect(out).toContain('anthropic') },
  error_class: { surface: 'rendered', probe: (out) => expect(out).toContain('api_status') },
  message: {
    surface: 'rendered',
    probe: (out) => expect(out).toContain('rate limited by upstream'),
  },
  attempts_sdk: { surface: 'rendered', probe: (out) => expect(out).toContain('(attempt 3)') },
  elapsed_ms: { surface: 'rendered', probe: (out) => expect(out).toContain('after 1200ms') },
  declared_per_attempt_ms: {
    surface: 'rendered',
    probe: (out) => expect(out).toContain('declared 600000ms'),
  },
  derived_ceiling_ms: {
    surface: 'rendered',
    probe: (out) => expect(out).toContain('ceiling 1860000ms'),
  },
  last_observed_status: {
    surface: 'rendered',
    probe: (out) => expect(out).toContain('(status 429)'),
  },
  retry_after_observed_ms: {
    surface: 'rendered',
    probe: (out) => expect(out).toContain('(Retry-After 30000ms observed)'),
  },
  // issue #600 PR 1a (D9) / PR 1b (#611): a failed drive already cost money — an operator staring
  // at "Drive failures:" must see that on the same screen, not only the machine surface. The
  // prompt figure reported===of===1 here, so the cache clause also carries `included in the
  // prompt` — the D2 truth rule fires on the failure line too, not only the step line.
  evidence_count: { surface: 'waived', reason: FENCE_WAIVER },
  gate_id: { surface: 'waived', reason: FENCE_WAIVER },
  // Gap 1, unit B: under `--verbose` only; the output without it is unchanged.
  model_text: {
    surface: 'rendered',
    probe: (out, verbose) => {
      expect(verbose).toContain('Model text: 1 request');
      expect(verbose).toContain('Request 1 (got no answer): sent 1, 2');
      expect(verbose).toContain('A fake prompt for the parity cell.');
      expect(out).not.toContain('Model text');
    },
  },
  model_attempts: {
    surface: 'rendered',
    probe: (out) => {
      expect(out).toContain('    Failed tries: 2 (transient 503, transient 503)');
      expect(out).toContain('overloaded upstream (status 503) (attempt 2)');
    },
  },
  model_choice: {
    surface: 'rendered',
    probe: (out) => expect(out).toContain("    Model: claude-haiku-5-5 (the step's own)"),
  },
  usage: {
    surface: 'rendered',
    probe: (out) => {
      expect(out).toContain('1200 prompt tokens');
      expect(out).toContain('40 output tokens');
      expect(out).toContain('cache read 500, wrote 0 (included in the prompt)');
    },
  },
} satisfies Record<keyof DriveFailureRecord, DisclosureRoute>;

const run = {
  id: 'run_test1',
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
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  terminal_state: false,
  drive_failures: { first_failed_at: ENTRY.at, total: 2, entries: [ENTRY, ENTRY_TRIES] },
} as unknown as RunRecord;

const store = {
  get: async () => snap(run),
  scan: scanning(() => [run]),
  ...neverPurges,
} as never;
const workflowStore = {
  get: async () => {
    throw new Error('not registered');
  },
  register: async () => {},
  list: async () => [],
} as never;

describe('#401 — every DriveFailureRecord field reaches an inspect reader', () => {
  it('runs each field OWN probe against the real rendered output', async () => {
    const out = await inspectRun('run_test1', store, workflowStore);
    const verbose = await inspectRun('run_test1', store, workflowStore, { verbose: true });
    for (const [field, route] of Object.entries(DRIVE_FAILURE_DISCLOSURE) as Array<
      [string, DisclosureRoute]
    >) {
      if (route.surface === 'rendered') route.probe(out, verbose);
      else
        expect(
          route.reason.trim().length,
          `waiver for '${field}' has an empty reason`,
        ).toBeGreaterThan(0);
    }
  });

  it('the registry covers every field, and waives only the two fence fields, for their written reason', () => {
    expect(Object.keys(DRIVE_FAILURE_DISCLOSURE).sort()).toEqual(
      [
        'at',
        'attempts_sdk',
        'declared_per_attempt_ms',
        'derived_ceiling_ms',
        'elapsed_ms',
        'error_class',
        'evidence_count',
        'gate_id',
        'last_observed_status',
        'message',
        'model_attempts',
        'model_choice',
        'model_text',
        'provider',
        'retry_after_observed_ms',
        'step',
        'usage',
      ].sort(),
    );
    // #715 (b) (02 §D.2): the two fields the drive_failing finding fences on are waived (what the run
    // held when the entry was appended — not a fact about the failure an operator acts on); every
    // other field renders, as in v1.
    expect(
      Object.entries(DRIVE_FAILURE_DISCLOSURE as Record<string, DisclosureRoute>)
        .filter(([, r]) => r.surface === 'waived')
        .map(([key, r]) => [key, (r as { reason: string }).reason])
        .sort(),
    ).toEqual([
      ['evidence_count', FENCE_WAIVER],
      ['gate_id', FENCE_WAIVER],
    ]);
  });
});
