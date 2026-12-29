// inspect-miss-words-3m.test.ts — caching 3-M A-2b2: the sentence a miss line ends in, one per
// cause and scope, and the words for the pause before a missed request. Each row is a `CostMiss` as
// core composes it for its real case (its `gap_s`, and the lifetime pair where the request it is
// compared with records one). On failure each row prints the `CostMiss` and the sentence; no row
// holds prompt text or a digest.
import { describe, expect, it } from 'vitest';
import type { CostMiss } from '@sensigo/realm';
import { anthropicClause, gapWords, missSentence } from './inspect.js';

type Derived = CostMiss['derived'];
const REFERENCE = { from: 'reference' } as const;
const EARLIER_RUN = { from: 'earlier_run' } as const;
const list = (at: number): Derived['predecessor'] => ({ from: 'list', at });
/** A miss whose counts the sentence does not read: only its cause, scope, gap and lifetime matter. */
const miss = (
  derived: Omit<Derived, 'expected_tokens' | 'shortfall_tokens' | 'rule'> & {
    rule?: Derived['rule'];
  },
): CostMiss => ({
  position: 1,
  derived: { rule: 'exact', expected_tokens: 7000, shortfall_tokens: 7000, ...derived },
});
const ANTHROPIC_5M = { lifetime_s: 300, lifetime_from: 'written' } as const;

describe('caching 3-M A-2b2 — the sentence for each cause and scope', () => {
  // Can fail: two map entries swapped; the scope ignored for tools, model_changed or
  // cache_settings; lifetime_from ignored; {prev} always `request <k>` (the reference rows); k taken
  // as `at`; the gap printed for every cause; the lifetime clause keyed on `lifetime_s` rather than
  // the cause. Prints the CostMiss and the sentence.
  it.each<[string, CostMiss, string]>([
    [
      // A-2a2r (a): drive 2 on OpenAI against an Anthropic reference through a gateway, 20 minutes on.
      'provider_changed, against the reference',
      miss({
        cause: 'provider_changed',
        rule: 'tolerance',
        predecessor: REFERENCE,
        gap_s: 1200,
        ...ANTHROPIC_5M,
      }),
      "the provider differs from an earlier drive's request (another --provider, the API key that chose the provider when none was given, or an o1 model, which has its own provider)",
    ],
    [
      // A-2a2r (b): OpenAI at its own address against its reference through --base-url.
      'endpoint_changed, against the reference',
      miss({ cause: 'endpoint_changed', rule: 'tolerance', predecessor: REFERENCE, gap_s: 600 }),
      "the address moved between the provider's own and another one since an earlier drive's request (--base-url, ANTHROPIC_BASE_URL or OPENAI_BASE_URL)",
    ],
    [
      // A-2a2r (c): inside one list, a gateway's fallback model answered the second turn.
      'model_changed, inside one list',
      miss({ cause: 'model_changed', rule: 'tolerance', predecessor: list(0), gap_s: 2 }),
      'a different model answered than for request 1 (the endpoint answered from another model)',
    ],
    [
      // A-2a2r (e): drive 2 ran with another --model, on Anthropic.
      'model_changed, against the reference',
      miss({ cause: 'model_changed', predecessor: REFERENCE, gap_s: 600, ...ANTHROPIC_5M }),
      "a different model answered than for an earlier drive's request (the step or --model named another model, or the endpoint answered from another one)",
    ],
    [
      // A-2a2 correction 1 (b): inside one list, another writer's request with no parts.
      'parts_not_recorded',
      miss({ cause: 'parts_not_recorded', predecessor: list(0), gap_s: 1, ...ANTHROPIC_5M }),
      'the record holds no fingerprint of what one of the two requests sent, so the parts sent could not be compared',
    ],
    [
      // A-2a2s 1 (a): OpenAI's final request after a strict tool step's turns.
      'final_request, inside one list',
      miss({ cause: 'final_request', rule: 'tolerance', predecessor: list(1), gap_s: 2 }),
      "Realm's own final request of a tool step sends no tools, so its start differs from what request 2 cached",
    ],
    [
      // A-2a2s 2 (a): OpenAI's #313 ladder dropped strict between two turns.
      'strict_ladder, inside one list',
      miss({ cause: 'strict_ladder', rule: 'tolerance', predecessor: list(1), gap_s: 2 }),
      'Realm switched strict output on or off after request 2 (its own retries)',
    ],
    [
      // A-2a2s 2 (b): drive 2 through the same --base-url without drive 1's --strict-base-url.
      'strict_changed, against the reference',
      miss({ cause: 'strict_changed', rule: 'tolerance', predecessor: REFERENCE, gap_s: 3600 }),
      "strict output was sent on only one of this request and an earlier drive's request (--strict-base-url, a workflow edit, or Realm's own retries in either drive)",
    ],
    [
      // A-2a2 3 (a): the MCP server listed different tools before a repair opener.
      'tools, inside one list',
      miss({ cause: 'tools', predecessor: list(0), gap_s: 30, ...ANTHROPIC_5M }),
      'the tools differ from request 1 (the MCP server listed different tools)',
    ],
    [
      // A-2a2 3 (e): an Anthropic schema and profile edit between the drives.
      'tools, against the reference',
      miss({ cause: 'tools', predecessor: REFERENCE, gap_s: 1200, ...ANTHROPIC_5M }),
      "the tools differ from an earlier drive's request (the MCP server listed different tools, or the workflow changed: the step's tools, or on Anthropic its schema, which Realm sends as its answer tool)",
    ],
    [
      // A-2a2 3 (c): a profile edit between the drives.
      'system, against the reference',
      miss({ cause: 'system', predecessor: REFERENCE, gap_s: 1200, ...ANTHROPIC_5M }),
      "the system text differs from an earlier drive's request (the agent profile, the step's schema, or another Realm version)",
    ],
    [
      // A-2a2s 3 (a): an Anthropic repair opener's feedback under a marked conversation.
      'repair_feedback, inside one list',
      miss({ cause: 'repair_feedback', predecessor: list(0), gap_s: 20, ...ANTHROPIC_5M }),
      "Realm's own repair feedback, added after a rejected answer, changed the prompt request 1 cached",
    ],
    [
      // A-2a2 1 (b): a workflow edit of the text before the step's first placeholder.
      'prompt, against the reference',
      miss({ cause: 'prompt', predecessor: REFERENCE, gap_s: 1200, ...ANTHROPIC_5M }),
      "the prompt differs from an earlier drive's request (the step's input, the workflow file, or that drive's repair feedback)",
    ],
    [
      // A-2a2 3 (d): JSON mode moved with --base-url between the drives, on a gateway.
      'format, against the reference',
      miss({ cause: 'format', rule: 'tolerance', predecessor: REFERENCE, gap_s: 1800 }),
      "the answer format differs from an earlier drive's request (JSON mode moved with --base-url)",
    ],
    [
      // Inside one list: the endpoint refused OpenAI's cache key, and Realm stopped sending it.
      'cache_settings, inside one list',
      miss({ cause: 'cache_settings', rule: 'tolerance', predecessor: list(0), gap_s: 2 }),
      "Realm stopped sending OpenAI's cache key after the endpoint refused it",
    ],
    [
      // A-2a2 4: drive 2 ran under --prompt-cache off, so no key went out.
      'cache_settings, against the reference',
      miss({ cause: 'cache_settings', rule: 'tolerance', predecessor: REFERENCE, gap_s: 1200 }),
      "what was marked for caching differs from an earlier drive's request (--prompt-cache, Realm dropping OpenAI's cache key after an endpoint refused it, or an edit that moved where the prompt's fixed start ends)",
    ],
    [
      // Per-step models, piece 4: the step asks for `effort: low` since the last drive.
      'effort_changed, against the reference',
      miss({ cause: 'effort_changed', predecessor: REFERENCE, gap_s: 600 }),
      "the effort differs from an earlier drive's request (the step, --effort, the workflow's default or realm.yaml asks for another one)",
    ],
    [
      // A-2b1 1 (b) position 4: turn 4, 420 s after turn 3's 5-minute write.
      'possibly_expired, a written lifetime',
      miss({ cause: 'possibly_expired', predecessor: list(3), gap_s: 420, ...ANTHROPIC_5M }),
      'possibly expired: it started 7 minutes after request 4, longer than the 5 minutes the provider granted',
    ],
    [
      // A-2a3 1 (d): GPT-5.6 explicit, 45 minutes after a 30-minute ask.
      'possibly_expired, an asked lifetime',
      miss({
        cause: 'possibly_expired',
        rule: 'tolerance',
        predecessor: REFERENCE,
        gap_s: 2700,
        lifetime_s: 1800,
        lifetime_from: 'asked',
      }),
      "possibly expired: it started 45 minutes after an earlier drive's request, longer than the 30 minutes Realm asked for",
    ],
    [
      // Against a reference whose start is not before this one (two hosts' clocks): no gap.
      'unexplained, no gap',
      miss({ cause: 'unexplained', predecessor: REFERENCE }),
      "nothing the cache covers differs on the record from an earlier drive's request; the provider may have dropped the entry",
    ],
    [
      // A-2b1 1 (c): a GPT-5.6 tool step (provider_rules, no lifetime) a day after its reference.
      'unexplained, a gap and no lifetime',
      miss({ cause: 'unexplained', rule: 'tolerance', predecessor: REFERENCE, gap_s: 86400 }),
      "nothing the cache covers differs on the record from an earlier drive's request; the provider may have dropped the entry; it started about 24 hours after that request",
    ],
    [
      // A-2b1 1 (d) position 2: 1.386 s after a 5-minute write; the lifetime is not printed.
      'unexplained, a gap and a lifetime',
      miss({ cause: 'unexplained', predecessor: list(1), gap_s: 1.386, ...ANTHROPIC_5M }),
      'nothing the cache covers differs on the record from request 2; the provider may have dropped the entry; it started 2 seconds after that request',
    ],
  ])('%s', (_label, value, sentence) => {
    expect(missSentence(value), JSON.stringify(value)).toBe(sentence);
  });
});

describe('caching 3-M C1 — the sentence against an earlier run', () => {
  // The real case, for every row: a second run of a step compared with the same step in an earlier
  // run, which C2 will produce; nothing writes such a reference yet. Can fail: `predecessorWords`
  // printing "an earlier drive's request" for every non-list place (every row that names the
  // request); the `reference` sentence used for `earlier_run` (tools, endpoint_changed,
  // provider_changed, cache_settings); strict_changed's or prompt's old sources kept. Prints the
  // CostMiss and the sentence.
  it.each<[string, CostMiss, string]>([
    [
      'provider_changed',
      miss({ cause: 'provider_changed', rule: 'tolerance', predecessor: EARLIER_RUN }),
      "the provider differs from an earlier run's request (another --provider, or the API key that chose the provider when none was given)",
    ],
    [
      'endpoint_changed',
      miss({ cause: 'endpoint_changed', predecessor: EARLIER_RUN }),
      "the address moved between the provider's own and another one since an earlier run's request (ANTHROPIC_BASE_URL)",
    ],
    [
      'model_changed',
      miss({ cause: 'model_changed', predecessor: EARLIER_RUN }),
      "a different model answered than for an earlier run's request (the step or --model named another model, or the endpoint answered from another one)",
    ],
    [
      'strict_changed',
      miss({ cause: 'strict_changed', predecessor: EARLIER_RUN }),
      "strict output was sent on only one of this request and an earlier run's request (a workflow edit, or Realm's own retries in either run)",
    ],
    [
      'tools',
      miss({ cause: 'tools', predecessor: EARLIER_RUN }),
      "the tools differ from an earlier run's request (the step's schema, which Realm sends as its answer tool on Anthropic)",
    ],
    [
      'system',
      miss({ cause: 'system', predecessor: EARLIER_RUN }),
      "the system text differs from an earlier run's request (the agent profile, the step's schema, or another Realm version)",
    ],
    [
      'prompt',
      miss({ cause: 'prompt', predecessor: EARLIER_RUN }),
      "the prompt's fixed start differs from an earlier run's request (the workflow file or its context values)",
    ],
    [
      'cache_settings',
      miss({ cause: 'cache_settings', predecessor: EARLIER_RUN }),
      "what was marked for caching differs from an earlier run's request (an edit that moved where the prompt's fixed start ends)",
    ],
    [
      'possibly_expired',
      miss({
        cause: 'possibly_expired',
        predecessor: EARLIER_RUN,
        gap_s: 1200,
        ...ANTHROPIC_5M,
      }),
      "possibly expired: it started 20 minutes after an earlier run's request, longer than the 5 minutes the provider granted",
    ],
    [
      'unexplained',
      miss({ cause: 'unexplained', predecessor: EARLIER_RUN, gap_s: 180 }),
      "nothing the cache covers differs on the record from an earlier run's request; the provider may have dropped the entry; it started 3 minutes after that request",
    ],
  ])('%s', (_label, value, sentence) => {
    expect(missSentence(value), JSON.stringify(value)).toBe(sentence);
  });
});

describe('caching 3-M C3 — the sentence when the agent profile changed', () => {
  // The real case, both rows: a profile edited between two drives of a run, or two runs of a
  // workflow. Can fail: the sentence naming `an earlier drive's request` for an `earlier_run` place
  // (that row), or another cause's words (both). Prints the CostMiss and the sentence.
  it.each<[string, CostMiss, string]>([
    [
      'against an earlier drive of this run',
      miss({ cause: 'agent_profile', predecessor: REFERENCE, gap_s: 1200, ...ANTHROPIC_5M }),
      "the step's agent profile changed since an earlier drive's request",
    ],
    [
      'against an earlier run',
      miss({ cause: 'agent_profile', predecessor: EARLIER_RUN, gap_s: 180 }),
      "the step's agent profile changed since an earlier run's request",
    ],
  ])('%s', (_label, value, sentence) => {
    expect(missSentence(value), JSON.stringify(value)).toBe(sentence);
  });
});

describe("caching 3-M A-2b2 — the gap's words", () => {
  // Can fail: the seconds rounded down (the 1.386 and 420.25 rows), no carry of 60 seconds (the
  // 179.5 row reads "2 minutes 60 seconds"), no day unit (the 172800 row). 1.386 is live-899's
  // drive_a, positions 1 to 2. Prints the seconds and the words.
  it.each<[number, string]>([
    [1.386, '2 seconds'],
    [59, '59 seconds'],
    [60, '60 seconds'],
    [179.5, '3 minutes'],
    [301, '5 minutes 1 second'],
    [420.25, '7 minutes 1 second'],
    [3599, '59 minutes 59 seconds'],
    [3601, '60 minutes 1 second'],
    [7200, 'about 2 hours'],
    [86400, 'about 24 hours'],
    [172800, 'about 2 days'],
  ])('%s seconds read "%s"', (seconds, words) => {
    expect(gapWords(seconds), `seconds=${String(seconds)}`).toBe(words);
  });
});

describe('caching 3-M B3b — what Anthropic said, in words', () => {
  type Said = NonNullable<CostMiss['provider']>;
  const said = (provider: Said): CostMiss => ({
    ...miss({ cause: 'possibly_expired', predecessor: list(3), gap_s: 420, ...ANTHROPIC_5M }),
    provider,
  });
  const COUNT = ' (about 1200 tokens it could not reuse)';

  // Can fail: two map entries swapped; the count printed when Anthropic gave none; one shared count
  // suffix for every reason (the `unknown` row with a count). Prints the CostMiss and the clause.
  it.each<[string, Said, string]>([
    // The real cases of each reason are in step-view.test.ts; here, what each says to the operator.
    [
      'messages_changed, with a count',
      { reason: 'messages_changed', cache_missed_input_tokens: 1200 },
      `the messages changed${COUNT}`,
    ],
    ['messages_changed, no count', { reason: 'messages_changed' }, 'the messages changed'],
    [
      'system_changed, with a count',
      { reason: 'system_changed', cache_missed_input_tokens: 1200 },
      `the system text changed${COUNT}`,
    ],
    ['system_changed, no count', { reason: 'system_changed' }, 'the system text changed'],
    [
      'tools_changed, with a count',
      { reason: 'tools_changed', cache_missed_input_tokens: 1200 },
      `the tools changed${COUNT}`,
    ],
    ['tools_changed, no count', { reason: 'tools_changed' }, 'the tools changed'],
    [
      'model_changed, with a count',
      { reason: 'model_changed', cache_missed_input_tokens: 1200 },
      `the model changed${COUNT}`,
    ],
    ['model_changed, no count', { reason: 'model_changed' }, 'the model changed'],
    [
      'previous_message_not_found',
      { reason: 'previous_message_not_found' },
      'it could not find the earlier request',
    ],
    ['unavailable', { reason: 'unavailable' }, 'it could not compare the two requests'],
    [
      'no_divergence',
      { reason: 'no_divergence' },
      'it found no difference between the two requests',
    ],
    ['unknown', { reason: 'unknown' }, 'something Realm does not recognise yet'],
    [
      'unknown, with a count: its words alone',
      { reason: 'unknown', cache_missed_input_tokens: 1200 },
      'something Realm does not recognise yet',
    ],
  ])('%s', (_name, provider, words) => {
    const value = said(provider);
    expect(anthropicClause(value), JSON.stringify(value)).toBe(`; Anthropic says ${words}`);
  });

  // A miss with no answer from Anthropic: every line printed before this piece. Can fail: the clause
  // printed with empty words. Prints the clause.
  it('a miss Anthropic said nothing about has no clause', () => {
    const value = miss({ cause: 'unexplained', predecessor: list(3) });
    expect(anthropicClause(value), JSON.stringify(value)).toBe('');
  });
});
