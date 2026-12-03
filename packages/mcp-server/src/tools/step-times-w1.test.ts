// step-times-w1.test.ts — watcher W1: `get_run_state`'s step view shows when each attempt started and
// finished. Check 6 (the reply carrying each case passes the published schema on the wire and the
// strict floor) and check 7 (the words). The rule itself is pinned case by case in core's
// step-view.test.ts ("watcher W1"); each sentence below that says what Realm does is executed there.
// Each cell names (a) the break that turns it red and (b) what it prints when it fails.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync, rmSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import {
  CURRENT_WORKFLOW_SCHEMA_VERSION,
  writeTestClockFile,
  type RunRecord,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { createRealmMcpServer } from '../server.js';
import { sseJsonStringify } from '../sse-json.js';
import { makeTempHome, seedRun, type TempHome } from '../test-support/temp-home.js';

type Json = Record<string, unknown>;
interface Result {
  content: Array<{ type: string; text: string }>;
  structuredContent?: Json;
  isError?: boolean;
}

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..', '..');
const BUDGET = 120_000;

const T = (s: number) => `2026-11-27T09:00:${String(s).padStart(2, '0')}.000Z`;
const FLOW = {
  id: 'w1-flow',
  name: 'w1-flow',
  version: 1,
  schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
  steps: {
    fetch: { description: 'Fetch.', execution: 'auto', handler: 'fetch_it' },
    draft: { description: 'Draft.', execution: 'agent', depends_on: ['fetch'] },
    answer: { description: 'Answer.', execution: 'agent', depends_on: ['fetch'] },
  },
} as unknown as WorkflowDefinition;
const exec = (step_id: string, started_at: string, completed_at: string, extra: Json = {}) => ({
  step_id,
  kind: 'execution',
  status: 'success',
  started_at,
  completed_at,
  duration_ms: 1,
  input_summary: {},
  output_summary: {},
  evidence_hash: `h-${step_id}`,
  ...extra,
});
/** One run whose three steps carry the three cases: 2(b) `fetch`, 2(a) `draft`, 2(c) `answer`. */
const RUN = {
  id: 'w1-run',
  workflow_id: FLOW.id,
  workflow_version: 1,
  completed_steps: ['fetch', 'draft', 'answer'],
  in_progress_steps: [],
  failed_steps: [],
  skipped_steps: [],
  run_phase: 'running',
  version: 4,
  params: {},
  evidence: [
    exec('fetch', T(1), T(2)),
    exec('draft', T(40), T(41), {
      diagnostics: {
        input_token_estimate: 1,
        precondition_trace: [],
        cache: {
          state: 'engaged',
          basis: 'provider_reported',
          requests: [
            { request_index: 0, request_start: T(10), prompt_tokens: 5, output_tokens: 1 },
          ],
        },
      },
    }),
    exec('answer', T(50), T(50)),
  ],
  created_at: T(0),
  updated_at: T(50),
  terminal_state: false,
} as unknown as RunRecord;

let root: string;
let home: TempHome;
let client: Client;
let listed: Json;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'realm-w1-'));
  await writeTestClockFile(root, new Date('2026-11-27T09:10:00.000Z'));
  home = await makeTempHome({ home: root });
  await home.stores.workflowStore.register(FLOW);
  await seedRun(home.stores.runStore, RUN);
  const [ct, st] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'w1', version: '0' });
  await Promise.all([createRealmMcpServer({ ...home.stores }).connect(st), client.connect(ct)]);
  const tools = (await client.listTools()).tools;
  listed = tools.find((t) => t.name === 'get_run_state')!.outputSchema as Json;
}, BUDGET);
afterAll(async () => {
  await client?.close();
  await home?.cleanup();
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
});

/** The three time fields of a step's attempts, as the reply's twin carries them. */
function timesOf(reply: Json | undefined, step: string): Json[] {
  const steps = (reply?.['steps'] ?? {}) as Record<string, { attempts: Json[] }>;
  return (steps[step]?.attempts ?? []).map((a) =>
    Object.fromEntries(
      Object.entries(a).filter(([k]) =>
        ['started_at', 'completed_at', 'started_at_absent'].includes(k),
      ),
    ),
  );
}

describe('watcher W1 — attempt times on the wire', () => {
  it('6. a get_run_state reply carrying 2(a), 2(b) and 2(c) passes the published schema and the strict floor', async () => {
    // (a) red when get_run_state no longer passes the run's resolved definition to the view (then
    //     `fetch` and `answer` read `step_kind_unknown`), when a case's fields do not reach the wire,
    //     or when the published schema refuses them; (b) prints the carriers, the verdicts and each
    //     step's times. (A time described as a number in the zod view does not build: the zod type is
    //     checked against the view's own.)
    const r = (await client.callTool({
      name: 'get_run_state',
      arguments: { run_id: RUN.id, include_steps: true },
    })) as Result;
    const twin = r.structuredContent;
    const sdk = new AjvJsonSchemaValidator().getValidator(listed)(twin);
    const strict = new Ajv2020({ strict: true }).compile(listed);
    expect({
      isError: r.isError,
      twinIsText: twin !== undefined && sseJsonStringify(twin) === r.content[0]!.text,
      sdk: sdk.valid ? true : (sdk.errorMessage ?? 'invalid'),
      strict: strict(twin) ? true : JSON.stringify(strict.errors?.[0]),
      fetch: timesOf(twin, 'fetch'),
      draft: timesOf(twin, 'draft'),
      answer: timesOf(twin, 'answer'),
    }).toStrictEqual({
      isError: undefined,
      twinIsText: true,
      sdk: true,
      strict: true,
      fetch: [{ started_at: T(1), completed_at: T(2) }],
      draft: [{ started_at: T(10), completed_at: T(41) }],
      answer: [{ completed_at: T(50), started_at_absent: 'start_not_recorded' }],
    });
  });
});

describe('watcher W1 — the words', () => {
  const page = readFileSync(join(ROOT, 'docs/reference/mcp/run-state-and-health.md'), 'utf8');
  /** A table row's cells, trimmed of prettier's padding. */
  const row = (first: string) =>
    page
      .split('\n')
      .filter((l) => l.startsWith(`| ${first} `))
      .map((l) =>
        l.split(' | ').map((c) =>
          c
            .replace(/^\|\s*/, '')
            .replace(/\s*\|$/, '')
            .trim(),
        ),
      );
  const ROW_TIMES =
    "When the attempt started and finished. `started_at` is when its first model request was first sent, for an agent attempt whose first request Realm recorded or whose failed tries it timed (as `realm agent` records them; on a step with tools or OpenAI's strict output, Realm 0.50.0 or earlier recorded a request re-sent after a refusal from its re-send); for an `auto` step or a finalizer, when Realm called its handler or adapter; for a guard, when Realm checked it. An attempt Realm did or ended at one moment, such as a guard's check or a handler stopped by an abort, has the same time in both. `completed_at` is when the attempt's result reached Realm. Added after version 0.50.0.";
  const ROW_ABSENT =
    "Why there is no `started_at`: `start_not_recorded` (Realm has no record of when the work began: an outside agent or a person gave the answer, Realm answered without a model call, the first model request got no answer and Realm timed none of its tries (a step without `retry`, or a provider module's own tries), the entry's failed tries are not a list, or a re-send of the first request among them has no send time (as tries a program passes may), or Realm 0.45.0 or earlier wrote the entry), `step_kind_unknown` (the workflow's definition could not be read, or does not name the step), `unreadable` (the time recorded is not readable). Added after version 0.50.0.";
  const CHANGELOG_LINE =
    "- `get_run_state`'s step view shows when each attempt started and finished: `started_at` (for an agent step, when its first model request left) and `completed_at`, or `started_at_absent` when Realm has no record of the start.";

  it('7. the two docs rows sit right after `status`, word for word', () => {
    // (a) red when a row's words change, a row is missing, or the rows move from after `status`;
    //     (b) prints the rows found and the field names in table order.
    const lines = page.split('\n');
    const at = lines.findIndex((l) => l.startsWith('| `status` '));
    expect({
      times: row('`started_at`, `completed_at`'),
      absent: row('`started_at_absent`'),
      after: lines.slice(at + 1, at + 3).map((l) =>
        l
          .split(' | ')[0]!
          .replace(/^\|\s*/, '')
          .trim(),
      ),
    }).toStrictEqual({
      times: [['`started_at`, `completed_at`', ROW_TIMES]],
      absent: [['`started_at_absent`', ROW_ABSENT]],
      after: ['`started_at`, `completed_at`', '`started_at_absent`'],
    });
  });

  it('7. the two JSON examples that show an attempt carry the fields the tool now sends for it', () => {
    // (a) red when an example's attempt lacks its fields, the outside agent's shows a start, or an
    //     example's keys leave the order a reply carries them in (`driven_by` after the times, the
    //     walk's real replies, CR-WKW1-12); (b) prints each example's attempt keys.
    const blocks = [...page.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]!);
    const stepsExample = blocks.find((b) => b.startsWith('"steps": {\n  "classify"'));
    const outside = blocks.find((b) => b.includes('"channel": "mcp-stdio"'));
    const attemptOf = (text: string | undefined, wrap: (t: string) => string) =>
      text === undefined ? undefined : (JSON.parse(wrap(text)) as Json);
    const classify = attemptOf(stepsExample, (t) => `{${t}}`) as
      { steps: { classify: { attempts: Json[] } } } | undefined;
    const pick = (a: Json | undefined) =>
      a === undefined
        ? undefined
        : Object.keys(a).filter((k) =>
            ['started_at', 'completed_at', 'started_at_absent'].includes(k),
          );
    const ana = attemptOf(outside, (t) => t);
    const first = classify?.steps.classify.attempts[0];
    expect({
      classify: pick(first),
      classifyKeys: first === undefined ? undefined : Object.keys(first),
      outside: pick(ana),
      outsideKeys: ana === undefined ? undefined : Object.keys(ana),
      outsideAbsent: ana?.['started_at_absent'],
    }).toStrictEqual({
      classify: ['started_at', 'completed_at'],
      classifyKeys: ['attempt', 'status', 'started_at', 'completed_at', 'driven_by', 'cost'],
      outside: ['completed_at', 'started_at_absent'],
      outsideKeys: [
        'attempt',
        'status',
        'completed_at',
        'started_at_absent',
        'driven_by',
        'cost_unrecorded',
      ],
      outsideAbsent: 'start_not_recorded',
    });
  });

  it('7. the CHANGELOG line, under [Unreleased] → Added', () => {
    // (a) red when the line changes or moves out of `### Added`; (b) prints the section's matches.
    // #871's form: `[Unreleased]` until a release renames it, then the first release section above
    // `[0.50.0]`, so the cell still finds the line after the release that ships it.
    const changelog = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
    const start = changelog.includes('## [Unreleased]')
      ? changelog.indexOf('## [Unreleased]')
      : changelog.indexOf('\n## [') + 1;
    const section = changelog.slice(start, changelog.indexOf('\n## [0.50.0]'));
    const added = section.split('\n### Added\n')[1]?.split('\n### ')[0] ?? '';
    expect(
      added.split('\n').filter((l) => l.includes('step view shows when each attempt')),
    ).toStrictEqual([CHANGELOG_LINE]);
  });
});
