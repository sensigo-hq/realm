// watcher-view-w2.test.ts — watcher W2: a server built with `limits.watch` is for a caller that only
// watches runs. It may call only the reading tools, and every reply of theirs shows each run's shape
// and none of its data: the ids, status, times, each step's attempts, times and costs and each
// failure's kind and code stay readable; a value shows as its type and size (a list or an object as
// one shape), the question is withheld, the prompt fingerprints are shaped, and the receipt says
// `values_cause: watch_key`. Through real servers on a temp home (in-memory transport; the SDK's
// client checks get_run_state's structuredContent against its listed outputSchema). The names and
// the markers are fictional.
// Beside each cell: (a) the break that turns it red; (b) what it prints on failure.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync, rmSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  CURRENT_WORKFLOW_SCHEMA_VERSION,
  compileDisclosure,
  workflowNotFoundError,
  writeTestClockFile,
  type DeclaredCause,
  type DisclosureSet,
  type PriceSource,
  type RunRecord,
  type WorkflowDefinition,
  type WorkflowRegistrar,
} from '@sensigo/realm';
import { createRealmMcpServer, type RealmMcpServerOptions } from '../server.js';
import { READING_TOOLS } from '../tool-annotations.js';
import { declared } from '../test-support/declared.js';
import { makeTempHome, seedRun, type TempHome } from '../test-support/temp-home.js';
import { handleGetRunState } from './get-run-state.js';

type Json = Record<string, unknown>;
interface Result {
  content: Array<{ type: string; text: string }>;
  structuredContent?: Json;
  isError?: boolean;
}
type Call = (tool: string, args: Json) => Promise<Result>;

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..', '..');
const BUDGET = 120_000;
const T0 = '2026-01-01T00:00:00.000Z';
const T1 = '2026-01-01T00:00:01.000Z';
const T2 = '2026-01-01T00:00:02.000Z';
const LATER = '2099-01-01T00:00:00.000Z';

// ─── The fixture: a run with a distinct marker in each place that can carry its data ───────────
/** Each marker, by where it is planted. None of them may reach a watcher. */
const MARK = {
  paramValue: 'MK-PARAM-VALUE',
  paramKey: 'MK-PARAM-KEY',
  stepInput: 'MK-STEP-INPUT',
  stepOutput: 'MK-STEP-OUTPUT',
  previewKey: 'MK-PREVIEW-KEY',
  previewValue: 'MK-PREVIEW-VALUE',
  question: 'MK-QUESTION',
  gateMessage: 'MK-GATE-MESSAGE',
  failure: 'MK-FAILURE-WORDS',
  driveMessage: 'MK-DRIVE-MESSAGE',
  fingerprint: 'f1a9'.repeat(16),
  partFingerprint: '9e7d'.repeat(16),
  rememberedKey: 'MK-REMEMBERED-KEY',
  rememberedValue: 'MK-REMEMBERED-VALUE',
  driver: 'MK-DRIVER@host',
  answerer: 'MK-ANSWERER',
  account: 'MK-ACCOUNT-USER',
  registry: 'MK-REGISTRY-REASON',
} as const;

const agentStep = (extra: Json = {}) => ({
  description: 'A step.',
  execution: 'agent',
  depends_on: [],
  ...extra,
});
const flow = (id: string, steps: Json): WorkflowDefinition =>
  ({ id, name: id, version: 1, schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION, steps }) as never;
const REMEMBER = { as: 'customer', key: { id: 'run.params.id' }, keep_days: 30 };
const WATCHED = flow('w2-watched', {
  kept: agentStep({ remember: REMEMBER }),
  answered: agentStep({ trust: 'human_confirmed' }),
  broke: agentStep(),
  ask: agentStep({ trust: 'human_confirmed' }),
});
const OTHER = flow('w2-other', { a: agentStep() });

/** The request a priced attempt and the failed drive carry, with both prompt fingerprints. */
const REQUEST = {
  request_index: 0,
  request_start: T0,
  model: 'gpt-5',
  provider: 'openai',
  endpoint: 'default',
  cache_requested: 'provider_rules',
  cache_requested_source: 'stated',
  cache_requested_by: 'realm agent',
  prompt_tokens: 900,
  output_tokens: 5,
  cache_read_input_tokens: 0,
  prefix_sha256: MARK.fingerprint,
  prefix_chars: 48,
  prefix_parts: { system: MARK.partFingerprint },
};
const exec = (step_id: string, status: string, extra: Json = {}) => ({
  step_id,
  kind: 'execution',
  status,
  started_at: T0,
  completed_at: T1,
  duration_ms: 1,
  input_summary: { q: MARK.stepInput },
  output_summary: { a: MARK.stepOutput },
  evidence_hash: `h-${step_id}`,
  driven_by: { by: MARK.driver, by_source: 'stated', channel: 'mcp-http' },
  ...extra,
});
const record = (id: string, workflow_id: string, extra: Json): RunRecord =>
  ({
    id,
    workflow_id,
    workflow_version: 1,
    completed_steps: [],
    in_progress_steps: [],
    failed_steps: [],
    skipped_steps: [],
    run_phase: 'running',
    version: 2,
    params: {},
    evidence: [],
    created_at: T0,
    updated_at: T1,
    terminal_state: false,
    ...extra,
  }) as never;
const RUN = record('w2-run-1', WATCHED.id, {
  completed_steps: ['kept', 'answered'],
  failed_steps: ['broke'],
  run_phase: 'gate_waiting',
  version: 3,
  params: { id: 'C-1', note: MARK.paramValue, [MARK.paramKey]: 1 },
  evidence: [
    exec('kept', 'success', {
      diagnostics: {
        input_token_estimate: 1,
        precondition_trace: [],
        cache: { state: 'engaged', basis: 'provider_reported', requests: [REQUEST] },
      },
      remembered: {
        as: 'customer',
        key: { id: MARK.rememberedKey },
        value: { name: MARK.rememberedValue },
        expires_at: '2026-01-31T00:00:01.000Z',
      },
    }),
    exec('answered', 'success'),
    {
      ...exec('answered', 'success'),
      kind: 'gate_response',
      started_at: T2,
      completed_at: T2,
      input_summary: { choice: 'approve' },
      output_summary: { choice: 'approve' },
      evidence_hash: 'g2',
      responded_by: MARK.answerer,
      claim_proof: { proof: 'unverifiable', cause: 'store_keeps_no_claims' },
      answer: {
        route: 'slack',
        channel_evidence: { team: 'T1', user: MARK.account, ts: '1.2', thread_ts: '1.1' },
      },
      admitted_by: 'no_named_answerer',
      driven_by: undefined,
    },
    exec('broke', 'error', {
      error: MARK.failure,
      error_code: 'ENGINE_HANDLER_FAILED',
      error_category: 'ENGINE',
    }),
    exec('ask', 'success'),
  ],
  drive_failures: {
    first_failed_at: T0,
    total: 1,
    entries: [
      {
        at: T0,
        step: 'kept',
        provider: 'openai',
        error_class: 'api_status',
        message: MARK.driveMessage,
        elapsed_ms: 1,
        usage: [REQUEST],
      },
    ],
  },
  pending_gate: {
    gate_id: 'gate-1',
    step_name: 'ask',
    preview: { [MARK.previewKey]: MARK.previewValue },
    choices: ['approve', 'reject'],
    opened_at: T1,
    expires_at: LATER,
    on_expiry: 'abort',
    owner: 'alice',
    answerers: ['bob'],
    resolved_message: MARK.question,
    resolution_messages: { approve: MARK.gateMessage, reject: 'Rejected.' },
  },
  updated_at: T2,
});
/** Check 7: a stored status that is not one of Realm's words, beside one that is. */
const WORDS_RUN = record('w2-run-words', WATCHED.id, {
  completed_steps: ['kept', 'answered'],
  evidence: [exec('kept', 'x-not-a-word'), exec('answered', 'success')],
});
const OTHER_RUN = record('w2-run-other', OTHER.id, {});
/** A price for every request, so each cost carries its money. */
const PRICES: PriceSource = {
  price: (input) => ({
    priced: { total: 0.125, uncached_counterfactual: 0.125 },
    priced_by: {
      source_class: 'price_list',
      source_ref: '@pydantic/genai-prices',
      version: '0.1.12',
      matched_model: input.model,
      matched_provider: 'openai',
      date_basis: 'current',
      source_note: 'the installed price list',
    },
  }),
};
/** A registry whose directory cannot be read: list_workflows' error arm, its reason a marker. */
const BROKEN_REGISTRY: WorkflowRegistrar = declared({
  register: async () => {},
  get: async (id: string) => {
    const d = [WATCHED, OTHER].find((x) => x.id === id);
    if (d === undefined) throw workflowNotFoundError(id);
    return d;
  },
  list: async () => [],
  listWithDiagnostics: async () => ({
    workflows: [],
    unreadable: [{ file: '/srv/realm/workflows', class: 'registry_broken', reason: MARK.registry }],
    mismatched: [],
  }),
} as unknown as WorkflowRegistrar);

let root: string;
let home: TempHome;
const clients: Client[] = [];

/** A provider that gives `cause` for every subject, or the resolved set with none. */
const providerOf =
  (cause?: Extract<DeclaredCause, 'load_failed' | 'manifest_changed'>) =>
  async (): Promise<DisclosureSet> =>
    compileDisclosure(
      [],
      cause === undefined
        ? { declared: 'resolved', audience: 'agent', environment: 'swept' }
        : { declared: 'partial', cause, audience: 'agent', environment: 'swept' },
    ).set;

async function connect(extra: Partial<RealmMcpServerOptions> = {}): Promise<Call> {
  const server = createRealmMcpServer({
    ...home.stores,
    gateAnswers: 'permitted',
    priceSourceProvider: async () => PRICES,
    ...extra,
  });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'w2', version: '0' });
  await Promise.all([server.connect(st), client.connect(ct)]);
  // The client then checks get_run_state's structuredContent against the listed schema.
  await client.listTools();
  clients.push(client);
  return async (tool, args) => (await client.callTool({ name: tool, arguments: args })) as Result;
}
const WATCH = { caller: 'dash', watch: true } as const;
const textOf = (r: Result): string => r.content[0]!.text;
const bodyOf = (r: Result): Json => JSON.parse(textOf(r)) as Json;
const receiptOf = (r: Result): Json => bodyOf(r)['disclosure'] as Json;
const at = (v: unknown, ...path: Array<string | number>): unknown =>
  path.reduce<unknown>((o, k) => (o as Record<string | number, unknown> | undefined)?.[k], v);
/** A shape the walk shows in place of a value: `‹…›`. */
const SHAPE = /^‹[^›]*›$/;
const shaped = (v: unknown): boolean => typeof v === 'string' && SHAPE.test(v);
const READ = { run_id: RUN.id, include_steps: true };
const QUESTION = 'withheld (this key only watches runs)';
const ASK = "Ask the server's operator for a key that allows it.";
const watchSentence = (tool: string) =>
  `Key 'dash' may not call ${tool}: it only watches runs, so it may call only the reading tools (${READING_TOOLS.join(', ')}). ${ASK}`;

/** Every reply of the three reading tools, ok and one error arm each, and two refusals. */
async function everyReply(call: Call, broken: Call): Promise<Record<string, Result>> {
  return {
    'list_workflows ok': await call('list_workflows', {}),
    'list_workflows error': await broken('list_workflows', {}),
    'get_workflow_protocol ok': await call('get_workflow_protocol', { workflow_id: WATCHED.id }),
    'get_workflow_protocol error': await call('get_workflow_protocol', { workflow_id: 'w2-none' }),
    'get_run_state ok': await call('get_run_state', READ),
    'get_run_state ok, no steps': await call('get_run_state', { run_id: RUN.id }),
    'get_run_state error': await call('get_run_state', { run_id: 'w2-none' }),
    'start_run refused': await call('start_run', { workflow_id: WATCHED.id }),
    'execute_step refused': await call('execute_step', {
      run_id: RUN.id,
      command: 'kept',
      params: {},
    }),
  };
}
/** The object replies of the three reading tools (the error of get_workflow_protocol is a string). */
const OBJECT_REPLIES = [
  'list_workflows ok',
  'list_workflows error',
  'get_workflow_protocol ok',
  'get_run_state ok',
  'get_run_state ok, no steps',
  'get_run_state error',
];

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'realm-w2-'));
  await writeTestClockFile(root, new Date('2026-01-01T00:10:00.000Z'));
  home = await makeTempHome({ home: root });
  for (const d of [WATCHED, OTHER]) await home.stores.workflowStore.register(d);
  for (const r of [RUN, WORDS_RUN, OTHER_RUN]) await seedRun(home.stores.runStore, r);
}, BUDGET);
afterAll(async () => {
  for (const c of clients.splice(0)) await c.close();
  await home?.cleanup();
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
}, BUDGET);

describe('check 1 — nothing leaks to a watcher', () => {
  it(
    'no marker reaches any reply of the three reading tools, ok or error, or a refusal',
    async () => {
      const replies = await everyReply(
        await connect({ limits: WATCH }),
        await connect({ limits: WATCH, workflowStore: BROKEN_REGISTRY }),
      );
      const leaks: Record<string, string[]> = {};
      for (const [label, r] of Object.entries(replies)) {
        const carried = `${textOf(r)}\n${JSON.stringify(r.structuredContent ?? null)}`;
        leaks[label] = Object.entries(MARK)
          .filter(([, marker]) => carried.includes(marker))
          .map(([name]) => name);
      }
      // (a) red when the one-shape rule is off (`paramKey` and `previewKey` show), or the
      //     fingerprints are left `fact` (`fingerprint`, `partFingerprint`); (b) prints each reply's
      //     leaked markers by name.
      expect(leaks).toStrictEqual(Object.fromEntries(Object.keys(replies).map((l) => [l, []])));
    },
    BUDGET,
  );

  it(
    'CONTROL: on a server with no limits the same reply shows the markers (the fixture plants them)',
    async () => {
      const text = textOf(await (await connect())('get_run_state', READ));
      const shown = Object.entries(MARK)
        .filter(([, marker]) => text.includes(marker))
        .map(([name]) => name);
      // (a) red when the fixture stops planting a marker get_run_state shows; (b) prints the names.
      expect(shown).toStrictEqual([
        'paramValue',
        'paramKey',
        'previewKey',
        'previewValue',
        'question',
        'gateMessage',
        'failure',
        'driveMessage',
        'fingerprint',
        'partFingerprint',
        'rememberedKey',
        'driver',
        'answerer',
        'account',
      ]);
    },
    BUDGET,
  );
});

describe('check 2 — the shape stays', () => {
  it(
    "get_run_state on a watch server: the run's facts and each step's facts show their stored values",
    async () => {
      const b = bodyOf(await (await connect({ limits: WATCH }))('get_run_state', READ));
      const kept = at(b, 'steps', 'kept', 'attempts', 0);
      const answered = at(b, 'steps', 'answered');
      const cost = at(kept, 'cost');
      const failedCost = at(b, 'drive_failure_costs', 0, 'cost');
      const facts = {
        run: [b['run_id'], b['workflow_id'], b['run_phase'], b['created_at'], b['updated_at']],
        basis: [at(b, 'basis', 'run_version'), at(b, 'basis', 'as_of')],
        failure: at(b, 'failures', 0, 'code'),
        failureStep: at(b, 'failures', 0, 'step'),
        failureCategory: at(b, 'failures', 0, 'category'),
        gate: [at(b, 'pending_gate', 'owner'), at(b, 'pending_gate', 'answerers')],
        attempt: [
          at(kept, 'attempt'),
          at(kept, 'status'),
          at(kept, 'started_at'),
          at(kept, 'completed_at'),
        ],
        driver: [at(kept, 'driven_by', 'by_source'), at(kept, 'driven_by', 'channel')],
        remembered: [at(kept, 'remembered', 'as'), at(kept, 'remembered', 'expires_at')],
        cost: [
          at(cost, 'requests'),
          at(cost, 'basis'),
          at(cost, 'state'),
          at(cost, 'prompt', 'value'),
          at(cost, 'output', 'value'),
          at(cost, 'models', 'reported'),
          at(cost, 'cache_head', 'entries', 0, 'chars'),
          at(cost, 'money', 'total'),
        ],
        cacheRequested: at(cost, 'cache_requested', 'entries', 0),
        stepTotal: at(b, 'steps', 'kept', 'total', 'total'),
        answeredAttempt: [
          at(answered, 'attempts', 0, 'started_at_absent'),
          at(answered, 'attempts', 0, 'cost_unrecorded'),
        ],
        answer: [
          at(answered, 'answers', 0, 'choice'),
          at(answered, 'answers', 0, 'at'),
          at(answered, 'answers', 0, 'answered_by', 'by_source'),
          at(answered, 'answers', 0, 'claim_proof'),
          at(answered, 'answers', 0, 'admitted_by'),
        ],
        failedDrive: [
          at(failedCost, 'requests'),
          at(failedCost, 'prompt', 'value'),
          at(failedCost, 'output', 'value'),
          at(failedCost, 'money', 'total'),
        ],
      };
      // (a) red when `steps` is one `bounded` row again (every step leaf a shape), or
      //     `drive_failure_costs[].cost` is (the failed drive's numbers shapes); (b) prints the facts.
      expect(facts).toStrictEqual({
        run: [RUN.id, WATCHED.id, 'gate_waiting', T0, T2],
        basis: [3, '2026-01-01T00:10:00.000Z'],
        failure: 'ENGINE_HANDLER_FAILED',
        failureStep: 'broke',
        failureCategory: 'ENGINE',
        gate: ['alice', ['bob']],
        attempt: [1, 'success', T0, T1],
        driver: ['stated', 'mcp-http'],
        remembered: ['customer', '2026-01-31T00:00:01.000Z'],
        cost: [1, 'provider_reported', 'engaged', 900, 5, 1, 48, 0.125],
        cacheRequested: {
          value: 'provider_rules',
          source: 'stated',
          by: 'realm agent',
          provider: 'openai',
        },
        stepTotal: 0.125,
        answeredAttempt: ['start_not_recorded', 'not_measured_by_realm'],
        answer: [
          'approve',
          T2,
          'stated',
          { proof: 'unverifiable', cause: 'store_keeps_no_claims' },
          'no_named_answerer',
        ],
        failedDrive: [1, 900, 5, 0.125],
      });
    },
    BUDGET,
  );

  it(
    'what can carry a run’s data or a person’s name is shaped, the question withheld (Words 3)',
    async () => {
      const b = bodyOf(await (await connect({ limits: WATCH }))('get_run_state', READ));
      const kept = at(b, 'steps', 'kept', 'attempts', 0);
      const answer = at(b, 'steps', 'answered', 'answers', 0);
      const cells = {
        params: b['params'],
        preview: at(b, 'pending_gate', 'preview'),
        question: at(b, 'pending_gate', 'resolved_message'),
        messages: at(b, 'pending_gate', 'resolution_messages'),
        receiptQuestion: at(b, 'disclosure', 'question'),
        driver: shaped(at(kept, 'driven_by', 'by')),
        answerer: shaped(at(answer, 'answered_by', 'by')),
        account: [shaped(at(answer, 'account', 'user')), shaped(at(answer, 'account', 'team'))],
        models: shaped(at(kept, 'cost', 'models', 'names', 0)),
        rememberedKey: shaped(at(kept, 'remembered', 'key', 'id')),
        fingerprints: [
          shaped(at(b, 'drive_failures', 'entries', 0, 'usage', 0, 'prefix_sha256')),
          shaped(at(b, 'drive_failures', 'entries', 0, 'usage', 0, 'prefix_parts', 'system')),
        ],
      };
      // (a) red when the one-shape rule is off (params and preview keep their keys), or a member of
      //     the shaped list is a fact; (b) prints each cell.
      expect(cells).toStrictEqual({
        params: '‹object, 3 keys›',
        preview: '‹object, 1 key›',
        question: QUESTION,
        messages: QUESTION,
        receiptQuestion: 'withheld',
        driver: true,
        answerer: true,
        account: [true, true],
        models: true,
        rememberedKey: true,
        fingerprints: [true, true],
      });
    },
    BUDGET,
  );
});

describe('check 3 — one mark', () => {
  for (const [label, provider] of [
    ['the declared values read', undefined],
    ['a project whose declared values could not be read', providerOf('load_failed')],
  ] as const) {
    it(
      `every object reply of the reading tools says values_cause watch_key: ${label}`,
      async () => {
        const extra = provider !== undefined ? { disclosureProvider: provider } : {};
        const replies = await everyReply(
          await connect({ limits: WATCH, ...extra }),
          await connect({ limits: WATCH, workflowStore: BROKEN_REGISTRY, ...extra }),
        );
        const rows: Record<string, unknown> = {};
        for (const label of OBJECT_REPLIES) {
          const receipt = receiptOf(replies[label]!);
          rows[label] = [
            receipt['values'],
            receipt['values_cause'],
            receipt['declared_cause'] ?? null,
          ];
        }
        const declaredCause = provider !== undefined ? 'load_failed' : 'embedder_none';
        // (a) red when a set the door rebuilds (list_workflows' weakest standing) is made without
        //     the mark, or the receipt drops the cause; (b) prints each reply's three words.
        expect(rows).toStrictEqual(
          Object.fromEntries(
            OBJECT_REPLIES.map((l) => [l, ['withheld', 'watch_key', declaredCause]]),
          ),
        );
      },
      BUDGET,
    );
  }

  it(
    "get_workflow_protocol's string error is not walked: the same words with no limits",
    async () => {
      const args = { workflow_id: 'w2-none' };
      const watched = await (await connect({ limits: WATCH }))('get_workflow_protocol', args);
      const plain = await (await connect())('get_workflow_protocol', args);
      // (a) red when the string error is walked under the watch; (b) prints both texts.
      expect(textOf(watched)).toBe(textOf(plain));
    },
    BUDGET,
  );
});

describe('check 4 — the refusal', () => {
  it(
    'start_run and execute_step: CALL_OUTSIDE_LIMITS with the watch sentence, whole (Words 1)',
    async () => {
      const call = await connect({ limits: WATCH });
      const rows: Record<string, unknown> = {};
      for (const [tool, args] of [
        ['start_run', { workflow_id: WATCHED.id }],
        ['execute_step', { run_id: RUN.id, command: 'kept', params: {} }],
      ] as const) {
        const b = bodyOf(await call(tool, args));
        rows[tool] = {
          code: b['error_code'],
          errors: b['errors'],
          hint: b['context_hint'],
          action: b['agent_action'],
          values: (b['disclosure'] as Json)['values'] ?? null,
        };
      }
      // (a) red when the refusal is walked with the watch set (its sentences shapes, `values`
      //     withheld), or the sentence changes; (b) prints both refusals.
      expect(rows).toStrictEqual(
        Object.fromEntries(
          ['start_run', 'execute_step'].map((tool) => [
            tool,
            {
              code: 'CALL_OUTSIDE_LIMITS',
              errors: [watchSentence(tool)],
              hint: watchSentence(tool),
              action: 'report_to_user',
              values: null,
            },
          ]),
        ),
      );
    },
    BUDGET,
  );

  it(
    "with tools beside watch: a call outside tools gets today's tools sentence",
    async () => {
      const call = await connect({ limits: { ...WATCH, tools: ['get_run_state'] } });
      const b = bodyOf(await call('start_run', { workflow_id: WATCHED.id }));
      // (a) red when the watch sentence is chosen before the tools sentence; (b) prints the words.
      expect(b['errors']).toStrictEqual([
        `Key 'dash' may not call start_run: it may call only get_run_state. ${ASK}`,
      ]);
    },
    BUDGET,
  );

  it(
    "the watch's list_workflows hint never offers create_workflow",
    async () => {
      const hint = bodyOf(await (await connect({ limits: WATCH }))('list_workflows', {}))['hint'];
      // (a) red when the watch is not read as a limit on create_workflow; (b) prints the hint.
      expect(hint).toBe('Call get_workflow_protocol with a workflow_id before calling start_run.');
    },
    BUDGET,
  );
});

describe('check 5 — building the server (Words 2)', () => {
  const build = (limits: unknown) => () =>
    createRealmMcpServer({ ...home.stores, limits } as unknown as RealmMcpServerOptions);
  const words = (problem: string) =>
    `createRealmMcpServer: the limits option ${problem}. Refused when the server is built: a limit that is not understood could limit nothing. Fix the option.`;
  const REFUSED: Array<[string, unknown, string]> = [
    ['watch false', { caller: 'k', watch: false }, 'has a watch that is not true'],
    [
      'readOnly beside watch',
      { caller: 'k', readOnly: true, watch: true },
      'has both readOnly and watch (watch already allows only the reading tools)',
    ],
    [
      'a tool that does not read beside watch',
      { caller: 'k', watch: true, tools: ['get_run_state', 'start_run'] },
      `has watch and the tool "start_run" in tools, which is not a reading tool (the reading tools: ${READING_TOOLS.join(', ')})`,
    ],
    [
      'an unknown member',
      { caller: 'k', watcher: true },
      'has an unknown member "watcher" (its members are caller, readOnly, tools, workflows and watch)',
    ],
    ['no limit', { caller: 'k' }, 'names no limit: give readOnly, tools, workflows or watch'],
  ];
  for (const [what, limits, problem] of REFUSED) {
    it(`${what}: throws its named error`, () => {
      // (a) red when this rule is removed; (b) prints the thrown text.
      expect(build(limits)).toThrow(words(problem));
    });
  }
  const ACCEPTED: Array<[string, unknown]> = [
    ['watch alone', { caller: 'k', watch: true }],
    ['watch beside reading tools', { caller: 'k', watch: true, tools: ['get_run_state'] }],
    ['watch beside workflows', { caller: 'k', watch: true, workflows: [WATCHED.id] }],
  ];
  for (const [what, limits] of ACCEPTED) {
    it(`${what}: accepted`, () => {
      // (a) red when the rule refuses an allowed shape; (b) prints the thrown text.
      expect(build(limits)).not.toThrow();
    });
  }
});

describe("check 6 — today's two causes", () => {
  for (const cause of ['load_failed', 'manifest_changed'] as const) {
    it(
      `${cause}: the step facts real, names and fingerprints shaped, params with its keys`,
      async () => {
        const call = await connect({ disclosureProvider: providerOf(cause) });
        const b = bodyOf(await call('get_run_state', READ));
        const kept = at(b, 'steps', 'kept', 'attempts', 0);
        const usage = at(b, 'drive_failures', 'entries', 0, 'usage', 0);
        const params = b['params'] as Json;
        const receipt = b['disclosure'] as Json;
        const cells = {
          attempt: [at(kept, 'attempt'), at(kept, 'started_at'), at(kept, 'completed_at')],
          driver: shaped(at(kept, 'driven_by', 'by')),
          fingerprints: [
            shaped(at(usage, 'prefix_sha256')),
            shaped(at(usage, 'prefix_parts', 'system')),
          ],
          paramKeys: Object.keys(params).sort(),
          paramValues: Object.values(params).every(shaped),
          values: [receipt['values'], receipt['values_cause']],
          shapedDriver: (receipt['shaped'] as string[]).includes(
            'steps.kept.attempts[0].driven_by.by',
          ),
        };
        // (a) red when item 4's table is not applied under this cause (`steps` one `bounded` row),
        //     or the one-shape rule applies under it (params loses its keys); (b) prints the cells.
        expect(cells).toStrictEqual({
          attempt: [1, T0, T1],
          driver: true,
          fingerprints: [true, true],
          paramKeys: [MARK.paramKey, 'id', 'note'].sort(),
          paramValues: true,
          values: ['withheld', cause],
          shapedDriver: true,
        });
      },
      BUDGET,
    );
  }
});

describe("check 7 — words not Realm's own", () => {
  it(
    "under withheld values a stored status that is not one of Realm's words is shaped",
    async () => {
      const b = bodyOf(
        await (
          await connect({ limits: WATCH })
        )('get_run_state', { run_id: WORDS_RUN.id, include_steps: true }),
      );
      // (a) red when `status` is a plain fact (the stored word shows); (b) prints both statuses.
      expect({
        foreign: at(b, 'steps', 'kept', 'attempts', 0, 'status'),
        realms: at(b, 'steps', 'answered', 'attempts', 0, 'status'),
      }).toStrictEqual({ foreign: '‹string, 12 characters›', realms: 'success' });
    },
    BUDGET,
  );
});

describe('check 8 — normal mode unchanged', () => {
  it(
    "a server with no limits shows the run's data as the handler composed it, and a receipt with no withhold",
    async () => {
      const call = await connect();
      const b = bodyOf(await call('get_run_state', READ));
      const raw = JSON.parse(
        JSON.stringify(
          await handleGetRunState(READ, {
            runStore: home.stores.runStore,
            workflowStore: home.stores.workflowStore,
            priceSourceProvider: async () => PRICES,
          }),
        ),
      ) as Json;
      const DATA = [
        'params',
        'steps',
        'failures',
        'pending_gate',
        'drive_failures',
        'drive_failure_costs',
        'run_cost',
      ];
      const pick = (o: Json) => Object.fromEntries(DATA.map((k) => [k, o[k]]));
      const receipts: Record<string, string[]> = {};
      for (const [tool, args] of [
        ['list_workflows', {}],
        ['get_workflow_protocol', { workflow_id: WATCHED.id }],
        ['get_run_state', READ],
      ] as const) {
        receipts[tool] = Object.keys(receiptOf(await call(tool, args))).sort();
      }
      // (a) red when the one-shape rule applies whatever the cause (params a shape), or a field
      //     of item 4 is shaped with nothing withheld; (b) prints the reply's data and the keys.
      expect({ data: pick(b), receipts }).toStrictEqual({
        data: pick(raw),
        receipts: Object.fromEntries(
          ['list_workflows', 'get_workflow_protocol', 'get_run_state'].map((t) => [
            t,
            [
              'declared',
              'declared_cause',
              'environment',
              'hidden',
              'too_deep',
              'unchecked',
              'unmaskable',
              ...(t === 'get_run_state' ? ['question'] : []),
            ].sort(),
          ]),
        ),
      });
      expect(b['params']).toStrictEqual({ id: 'C-1', note: MARK.paramValue, [MARK.paramKey]: 1 });
    },
    BUDGET,
  );
});

describe('check 9 — the published schema', () => {
  /** The SDK's own Ajv, its 2020-12 class, as a client that reads the file builds it. */
  const sdkRequire = createRequire(
    createRequire(import.meta.url).resolve('@modelcontextprotocol/sdk/validation/ajv'),
  );
  type Validate = ((value: unknown) => boolean) & { errors?: unknown };
  const validatorOf = (): Validate => {
    const Ajv = (
      sdkRequire('ajv/dist/2020') as {
        default: new (o?: object) => { compile(s: object): Validate };
      }
    ).default;
    const schema = JSON.parse(
      readFileSync(join(ROOT, 'docs/reference/mcp/run-state.schema.json'), 'utf8'),
    ) as object;
    return new Ajv({ allErrors: true }).compile(schema);
  };

  it(
    'every get_run_state reply of checks 1, 3 and 6, and its own CALL_OUTSIDE_LIMITS refusal, is valid against run-state.schema.json',
    async () => {
      const validate = validatorOf();
      const watch = await connect({ limits: WATCH });
      const watchFailed = await connect({
        limits: WATCH,
        disclosureProvider: providerOf('load_failed'),
      });
      const replies: Record<string, Result> = {
        'watch ok': await watch('get_run_state', READ),
        'watch ok, no steps': await watch('get_run_state', { run_id: RUN.id }),
        'watch refusal': await watch('get_run_state', { run_id: 'w2-none' }),
        'watch, load_failed ok': await watchFailed('get_run_state', READ),
        'watch, load_failed refusal': await watchFailed('get_run_state', { run_id: 'w2-none' }),
        'watch beside workflows, outside them': await (
          await connect({ limits: { ...WATCH, workflows: [WATCHED.id] } })
        )('get_run_state', { run_id: OTHER_RUN.id }),
      };
      for (const cause of ['load_failed', 'manifest_changed'] as const) {
        const call = await connect({ disclosureProvider: providerOf(cause) });
        replies[`${cause} ok`] = await call('get_run_state', READ);
        replies[`${cause} refusal`] = await call('get_run_state', { run_id: 'w2-none' });
      }
      const rows: Record<string, unknown> = {};
      for (const [label, r] of Object.entries(replies)) {
        // A reply the server's own schema check refused is an error result whose text is a sentence.
        let body: unknown;
        try {
          body = bodyOf(r);
        } catch {
          rows[label] = { not_json: textOf(r) };
          continue;
        }
        rows[label] = validate(body) ? 'valid' : validate.errors;
      }
      // (a) red when `params`, `pending_gate.preview` or the refusal's `data` has no string arm
      //     (the watch shows them as one shape); (b) prints each reply's Ajv errors, or the server's
      //     own sentence when its schema check refused the reply first.
      expect(rows).toStrictEqual(Object.fromEntries(Object.keys(rows).map((l) => [l, 'valid'])));
      // The refusal of the limits is its own reply: its code, and its `data` the empty object.
      expect([
        bodyOf(replies['watch beside workflows, outside them']!)['error_code'],
        bodyOf(replies['watch beside workflows, outside them']!)['data'],
        bodyOf(replies['watch refusal']!)['data'],
      ]).toStrictEqual(['CALL_OUTSIDE_LIMITS', {}, '‹object, 0 keys›']);
    },
    BUDGET,
  );
});

describe('check 10 — the words, where each is shown', () => {
  const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
  /** A TSDoc comment's text as one line: each line's ` * ` dropped. */
  const flat = (text: string) =>
    text
      .split('\n')
      .map((l) => l.replace(/^\s*\*\s?/, '').trim())
      .join(' ');
  const SENTENCES: Array<[string, string, string]> = [
    [
      'Words 3',
      'packages/core/src/utils/disclosure-walk.ts',
      "watch_key: 'this key only watches runs'",
    ],
    [
      'Words 4, the watch clause',
      'packages/mcp-server/src/server.ts',
      "`watch`: a caller that only watches runs: only the reading tools, and every reply of theirs shows its values as their type and size (a list or an object as one shape), its question withheld and no prompt fingerprints, while the run's ids, status and times, each step's attempts, times and costs, and each failure's kind and code stay readable.",
    ],
    [
      'Words 4, the closed shape',
      'packages/mcp-server/src/server.ts',
      "a `readOnly` or `watch` that is not `true`, `readOnly` beside `tools` or `watch`, a tool name that is not one of Realm's tools or, beside `watch`, not a reading tool throws.",
    ],
    [
      'Words 5',
      'docs/reference/mcp/tools.md',
      "the receipt adds `values: withheld` and `question: withheld` and `values_cause` (`load_failed` or `manifest_changed`). When the server's key only watches runs (`limits.watch`), every reply of the reading tools does the same whatever `declared` says, a value that is a list or an object shows as one shape, its question reads `withheld (this key only watches runs)` and `values_cause` is `watch_key`.",
    ],
    [
      'Words 6',
      'docs/guides/connect-an-mcp-client.md',
      'and says `values: withheld` (and why, in `values_cause`) and `question: withheld`.',
    ],
    [
      // #828 unit 3a-ii, correction 1 (its Words 1): the sentence adds a code source's three texts,
      // and a failure's `code_source` is shown as an attempt's; both executed by its check 1
      // (tools/run-state-code-source-withheld-828.test.ts).
      'Words 7',
      'docs/reference/mcp/run-state-and-health.md',
      "When Realm withholds values (the receipt's `values` is `withheld`), `steps` and a failed drive's cost (`drive_failure_costs[].cost`) show as its shape, a string such as `‹string, 12 characters›`, only the text that can carry a run's data or a person's name (who drove or answered a step, the account, a model's name, a remembered key's text, a price's load error, and a code source's path, `use:` text and Realm version) and a word that is not one of Realm's own; their numbers, times and other words stay. Realm 0.50.0 also sent their numbers and true/false as shapes, such as `‹number›`, and the schema still allows it. A failure's `code_source` shows the same way as an attempt's. A gate's per-choice messages (`pending_gate.resolution_messages`) arrive then as one sentence, `withheld (declared values could not be read)`, `withheld (declared values changed)` or `withheld (this key only watches runs)`, in place of the map. Under a key that only watches runs, the run's parameters, a gate's preview and a refusal's `data` arrive as one shape, such as `‹object, 3 keys›`; the schema allows these too.",
    ],
    [
      'Words 8',
      'docs/reference/mcp/run-state-and-health.md',
      "| The receipt's words (`declared`, `declared_cause`, `environment`, `question`, `values_cause`) ",
    ],
    [
      'Words 9, the messages',
      'docs/reference/mcp/run-state.schema.json',
      '"description": "One sentence, \\"withheld (declared values could not be read)\\", \\"withheld (declared values changed)\\" or \\"withheld (this key only watches runs)\\", in place of the messages when Realm withholds values."',
    ],
    [
      'Words 10, Added',
      'CHANGELOG.md',
      "- `createRealmMcpServer`'s `limits` takes `watch: true` (beta): a caller that only watches runs. It may call only the reading tools, and every reply of theirs shows each run's shape (ids, status, times, each step's attempts, times and costs, each failure's kind and code) and none of its data: values as their type and size, a list or an object as one shape, the question withheld, no prompt fingerprints. The receipt says `values_cause: watch_key`.",
    ],
    [
      'Words 10, Changed',
      'CHANGELOG.md',
      "- When values are withheld, `get_run_state`'s step view and a failed drive's cost show as its shape only the text that can carry a run's data or a person's name, and keep their numbers, times and other words; the prompt fingerprints (`prefix_sha256`, `prefix_parts`) are shown as their shape; the receipt names why in `values_cause`, and its `shaped` list names each shaped step field.",
    ],
  ];
  for (const [label, path, sentence] of SENTENCES) {
    it(`${label}: ${path}`, () => {
      const text = path.endsWith('.ts') ? flat(read(path)) : read(path);
      // (a) red when the sentence is changed or dropped; (b) prints the label and a boolean.
      expect({ [label]: text.includes(sentence) }).toStrictEqual({ [label]: true });
    });
  }

  it('Words 9: the string arm of params, the preview and the refusal’s data, three times', () => {
    const text = read('docs/reference/mcp/run-state.schema.json');
    const count =
      text.split('"description": "Its shape, under a key that only watches runs."').length - 1;
    // (a) red when one of the three string arms is dropped or its words change; (b) prints the count.
    expect(count).toBe(3);
  });

  it('Words 7: the old sentence is gone', () => {
    // (a) red when the page keeps the 0.50.0 sentence; (b) prints a boolean.
    expect(
      read('docs/reference/mcp/run-state-and-health.md').includes(
        'a number or true/false inside `steps` or a failed drive',
      ),
    ).toBe(false);
  });
});
