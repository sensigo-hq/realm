// docs-pages-625.test.ts — issue #625 PR-2a, decision C174 (round 22, lane E1): every sentence
// docs/reference/testing-package.md says about behaviour #625 PR-2a adds or changes — what an
// `auto` step gets in a fixture run, and how a fixture that stalls on a step refused before its
// claim fails — is quoted here (read from the repository, whitespace folded) and the case it states
// is driven through `runFixtureTests` (and, where the page names them, the built `realm workflow
// test` and `realm workflow run`), so neither the page nor the behaviour can change alone.
//
// Every assertion carries (a) the change that turns it red and (b) what it prints on failure.
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createDefaultRegistry,
  CURRENT_WORKFLOW_SCHEMA_VERSION,
  type CreateResult,
  type CreateRunOptions,
  type LoadBearingRunRecordField,
  type RunRecord,
  type Snapshot,
  type StepHandler,
  type WorkflowDefinition,
  type RunStore,
} from '@sensigo/realm';
import {
  InMemoryStore,
  RUN_STORE_FIDELITY_LAWS,
  runFixtureTests,
  runStoreFidelityContract,
} from './index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const CLI = join(ROOT, 'packages/cli/dist/index.js');
const PAGE = 'docs/reference/testing-package.md';
const flat = (t: string) => t.replace(/\s+/g, ' ');

/** (a) red when the page no longer holds the sentence word for word; (b) prints the sentence. */
function claim(page: string, sentence: string): void {
  expect(
    flat(readFileSync(join(ROOT, page), 'utf8')),
    `${page} no longer says: ${sentence}`,
  ).toContain(flat(sentence));
}

/** The lines of the page's first fenced block that holds `marker`. */
function block(page: string, marker: string): string[] {
  const text = readFileSync(join(ROOT, page), 'utf8');
  const blocks = text.split(/^```[a-z]*\n/m).filter((_, i) => i % 2 === 1);
  const found = blocks.find((b) => b.includes(marker));
  if (found === undefined) throw new Error(`${page} has no block with: ${marker}`);
  return found.replace(/\n```[\s\S]*$/, '').split('\n');
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A fresh folder holding `workflow.yaml` and `fixtures/<name>.yaml` for each fixture given. */
function project(workflow: string[], fixtures: Record<string, string[]>): string {
  const dir = mkdtempSync(join(tmpdir(), 'realm-pages-625-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'home'));
  mkdirSync(join(dir, 'flow', 'fixtures'), { recursive: true });
  writeFileSync(join(dir, 'flow', 'workflow.yaml'), workflow.join('\n') + '\n');
  for (const [name, lines] of Object.entries(fixtures)) {
    writeFileSync(join(dir, 'flow', 'fixtures', `${name}.yaml`), lines.join('\n') + '\n');
  }
  return dir;
}

/** The built `realm`, with a fresh HOME inside the project folder. */
function realm(dir: string, args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: dir,
    env: { PATH: process.env['PATH'] ?? '', HOME: join(dir, 'home'), NO_COLOR: '1' },
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { code: r.status, out: r.stdout.split('\n').filter((l) => l !== '') };
}

/**
 * `realm workflow run` refuses a stdin that is not a terminal, so it is run under `script`, which
 * gives it one (util-linux and BSD spell the call differently).
 */
function realmOnATerminal(dir: string, args: string[]) {
  const q = (w: string) => `'${w.replaceAll("'", "'\\''")}'`;
  const argv =
    process.platform === 'darwin'
      ? ['-q', '/dev/null', process.execPath, CLI, ...args]
      : ['-qec', [process.execPath, CLI, ...args].map(q).join(' '), '/dev/null'];
  const r = spawnSync('script', argv, {
    cwd: dir,
    env: {
      PATH: process.env['PATH'] ?? '',
      HOME: join(dir, 'home'),
      NO_COLOR: '1',
      SHELL: '/bin/sh',
    },
    input: '',
    encoding: 'utf8',
    timeout: 60_000,
  });
  return {
    code: r.status,
    out: r.stdout
      .replaceAll('\r', '')
      .split('\n')
      .filter((l) => l !== ''),
  };
}

describe(
  '#625 PR-2a, C174 — testing-package.md’s sentences about fixture runs',
  { timeout: 60_000 },
  () => {
    it('an agent step’s input is the fixture’s answer; an auto step gets the run’s params with no depends_on, and nothing otherwise', async () => {
      claim(PAGE, "An agent step's input is the fixture's answer for it.");
      claim(
        PAGE,
        "An `auto` step gets what the engine gives it in a real run: the run's params when the step has no `depends_on`, and nothing otherwise.",
      );
      // issue #688 (add-only): a mapped handler or service step gets what its map builds.
      claim(
        PAGE,
        'A step with a `handler` or a `uses_service` and an `input_map` gets what the map builds.',
      );
      const seen: Record<string, unknown> = {};
      const capture = (step: string): StepHandler =>
        ({
          async execute(inputs: { params: Record<string, unknown> }) {
            seen[step] = inputs.params;
            return { data: { seen: true } };
          },
        }) as unknown as StepHandler;
      const registry = createDefaultRegistry();
      registry.register('handler', 'capture_first', capture('first'));
      registry.register('handler', 'capture_second', capture('second'));
      const dir = project(
        [
          'id: inputs',
          'name: inputs',
          'version: 1',
          'steps:',
          '  first:',
          '    description: First.',
          '    execution: auto',
          '    handler: capture_first',
          '  ask:',
          '    description: Ask.',
          '    execution: agent',
          '    depends_on: [first]',
          '    input_schema:',
          '      type: object',
          '      required: [verdict]',
          '      properties:',
          '        verdict: { enum: [yes, no] }',
          '  second:',
          '    description: Second.',
          '    execution: auto',
          '    depends_on: [ask]',
          '    handler: capture_second',
        ],
        {
          a: [
            'name: answered',
            'params: { order: 7 }',
            'agent_responses:',
            '  ask: { verdict: "yes" }',
            'expected: { final_state: completed }',
          ],
          b: [
            'name: refused answer',
            'params: { order: 7 }',
            'agent_responses:',
            '  ask: { verdict: "maybe" }',
            'expected: { final_state: completed }',
          ],
        },
      );
      // Loaded as project code, so the handlers run as they are.
      const results = await runFixtureTests({
        workflowPath: join(dir, 'flow'),
        fixturesPath: join(dir, 'flow', 'fixtures'),
        extensions: {
          registry,
          manifest: {
            modules: [],
            adapters: [],
            handlers: ['capture_first', 'capture_second'],
            processors: [],
          },
        },
      });
      const byName = Object.fromEntries(results.map((r) => [r.name, r]));
      // (a) red when an auto step with no depends_on does not get the run's params, or one after
      //     another step gets anything; (b) prints what each step got.
      expect(seen).toEqual({ first: { order: 7 }, second: {} });
      // (a) red when the agent step's input is not the fixture's answer (a refused answer passes, or
      //     an accepted one fails); (b) prints both results.
      expect([byName['answered'], byName['refused answer']]).toEqual([
        { name: 'answered', passed: true },
        { name: 'refused answer', passed: false, error: "Invalid input for step 'ask'" },
      ]);
    });

    it('a fixture that stalls on a precondition fails with the page’s two lines', async () => {
      claim(PAGE, 'For a step whose precondition fails (`error`, from `runFixtureTests`):');
      const shown = block(PAGE, 'Workflow stalled: nothing else can run.').filter((l) => l !== '');
      const dir = project(
        [
          'id: compute',
          'name: compute',
          'version: 1',
          'steps:',
          '  check:',
          '    description: Check.',
          '    execution: auto',
          '  compute:',
          '    description: Compute.',
          '    execution: auto',
          '    depends_on: [check]',
          "    preconditions: ['check.ok == true']",
        ],
        // `check` has no handler and depends on nothing, so it records the run's params: ok false.
        { a: ['name: stalls', 'params: { ok: false }', 'expected: { final_state: completed }'] },
      );
      const [result] = await runFixtureTests({
        workflowPath: join(dir, 'flow'),
        fixturesPath: join(dir, 'flow', 'fixtures'),
      });
      // (a) red when the error is not the page's block, line for line; (b) prints both.
      expect(result!.error?.split('\n')).toEqual(shown);
    });

    it('a stall on each check refused before the claim — a failed precondition, an invalid trust, a refused input — names every step, one line each, and no command', async () => {
      claim(
        PAGE,
        '| Reaches a point where nothing else can run, with a step refused before its claim: a failed precondition, an invalid `trust` or an input its schema refuses | `Workflow stalled: nothing else can run.`, then one line per step that cannot run (see below). Added after version 0.46.0 |',
      );
      claim(
        PAGE,
        'A fixture stalled this way fails with `Workflow stalled: nothing else can run.` and one line per step that cannot run, joined by newlines',
      );
      claim(
        PAGE,
        "It names no command that ends the run, because the run is in the runner's memory and no `realm run` command can reach it.",
      );
      const dir = project([], { a: ['name: stalls', 'expected: { final_state: completed }'] });
      // The loader refuses an invalid trust, so the workflow is handed in already loaded.
      const definition = {
        id: 'three',
        name: 'three',
        version: 1,
        schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
        steps: {
          p: {
            description: 'P.',
            execution: 'auto',
            depends_on: [],
            preconditions: ['run.params.ok == true'],
          },
          t: { description: 'T.', execution: 'auto', depends_on: [], trust: 'bogus_value' },
          s: {
            description: 'S.',
            execution: 'auto',
            depends_on: [],
            input_schema: { type: 'object', required: ['sku'] },
          },
        },
      } as unknown as WorkflowDefinition;
      const [result] = await runFixtureTests({
        workflowPath: join(dir, 'flow'),
        fixturesPath: join(dir, 'flow', 'fixtures'),
        definition,
      });
      // (a) red when the stall is not its first line and one line per refused step, each naming its
      //     check; (b) prints the error.
      expect(result!.error?.split('\n')).toEqual([
        'Workflow stalled: nothing else can run.',
        "'p' cannot run (precondition): Precondition failed for step 'p'. Precondition failed: 'run.params.ok == true'. Resolved value: undefined.",
        "'t' cannot run (trust): 'trust: \"bogus_value\"' is not a recognized value — the engine will refuse this step at dispatch (VALIDATION_TRUST_VALUE). Accepts auto, human_confirmed, human_reviewed — correct the value and 'realm workflow register <path>'.",
        "'s' cannot run (input_schema): Invalid input for step 's': the input must have required property 'sku'.",
      ]);
      // (a) red when the stall names a command that ends the run; (b) prints the error.
      expect(result!.error).not.toMatch(/realm run|abandon|advance/);
    });

    it('a missing handler beside a refused step: the stall lists it as cannot run here; the lines are `realm workflow run`’s, and `realm workflow test` indents them under FAIL', async () => {
      claim(
        PAGE,
        'one line per step that cannot run, joined by newlines: the step lines `realm workflow run` prints in the same state.',
      );
      claim(
        PAGE,
        "When the fixture stops before running it, beside a step that is refused before its claim, the stall lists it too, as `'<step>' cannot run here (capability): …`.",
      );
      claim(
        PAGE,
        "[`realm workflow test`](cli/realm-workflow.md#test) prints the second and later lines indented under the fixture's `FAIL` line.",
      );
      const dir = project(
        [
          'id: stall',
          'name: stall',
          'version: 1',
          'steps:',
          '  compute:',
          '    description: Compute.',
          '    execution: auto',
          "    preconditions: ['compute.ok == true']",
          '  call:',
          '    description: Call.',
          '    execution: auto',
          '    handler: nope_h',
        ],
        { a: ['name: stalls', 'expected: { final_state: completed }'] },
      );
      const [result] = await runFixtureTests({
        workflowPath: join(dir, 'flow'),
        fixturesPath: join(dir, 'flow', 'fixtures'),
      });
      const lines = result!.error!.split('\n');
      // (a) red when the step with no handler is left out of the stall, or named another way;
      //     (b) prints the error.
      expect(lines).toEqual([
        'Workflow stalled: nothing else can run.',
        "'compute' cannot run (precondition): Precondition failed for step 'compute'. Precondition failed: 'compute.ok == true'. Resolved value: undefined.",
        "'call' cannot run here (capability): handler 'nope_h' is not registered here — load the missing extension, or run the step on a runner that has it.",
      ]);
      const dev = realmOnATerminal(dir, ['workflow', 'run', 'flow']);
      const from = dev.out.indexOf(lines[0]!);
      // (a) red when `realm workflow run` prints other step lines in the same state; (b) prints its
      //     screen.
      expect({ code: dev.code, lines: dev.out.slice(from, from + lines.length) }).toEqual({
        code: 1,
        lines,
      });
      const test = realm(dir, ['workflow', 'test', 'flow', '-f', 'flow/fixtures']);
      const fail = test.out.findIndex((l) => l.startsWith('  FAIL stalls: '));
      // (a) red when `realm workflow test` does not print the first line on the FAIL line and each
      //     later line indented under it; (b) prints its screen.
      expect({ code: test.code, lines: test.out.slice(fail, fail + lines.length) }).toEqual({
        code: 1,
        lines: [`  FAIL stalls: ${lines[0]}`, ...lines.slice(1).map((l) => `    ${l}`)],
      });
    });

    it('a step whose service has no stand-in, on its own, fails the fixture with the engine’s message', async () => {
      claim(
        PAGE,
        "A step whose handler or adapter has no stand-in is not refused before its claim, so on its own it fails the fixture with the engine's message (the table above).",
      );
      const dir = project(
        [
          'id: orders',
          'name: orders',
          'version: 1',
          'services:',
          '  orders:',
          '    adapter: orders_api',
          '    trust: engine_delivered',
          'steps:',
          '  fetch:',
          '    description: Fetch.',
          '    execution: auto',
          '    uses_service: orders',
          '    operation: get',
        ],
        { a: ['name: unmocked', 'expected: { final_state: completed }'] },
      );
      const [result] = await runFixtureTests({
        workflowPath: join(dir, 'flow'),
        fixturesPath: join(dir, 'flow', 'fixtures'),
      });
      // (a) red when such a step stalls the fixture instead of failing with the engine's message
      //     (the page's table row); (b) prints the error.
      expect(result!.error).toBe(
        "Adapter 'orders_api' for service 'orders' is not registered. Declare this adapter under 'adapters:' in realm.yaml at your deployment root.",
      );
      claim(
        PAGE,
        "| Has no stand-in for a service the run calls | `Adapter 'orders_api' for service 'orders' is not registered. Declare this adapter under 'adapters:' in realm.yaml at your deployment root.` |",
      );
    });
  },
);

const CORE_PAGE = 'docs/reference/core-library.md';
const FIDELITY_DEFINITION: WorkflowDefinition = {
  id: 'w',
  name: 'w',
  version: 1,
  steps: { work: { description: 'W.', execution: 'agent', depends_on: [] } },
};

/** #616 PR-1a unit 16a — the copies core-library.md's "Check a store" table runs the fidelity
 *  contract on: InMemoryStore with ONE thing changed. This one keeps InMemoryStore's declaration,
 *  which lists `capability_blocks`, and drops that field on `update`: the lie the table shows. */
class DropsCapabilityBlocks extends InMemoryStore {
  override async update(record: RunRecord): Promise<Snapshot> {
    const { capability_blocks: _dropped, ...rest } = record;
    return super.update(rest);
  }
}
/** Lists no fields, and still keeps the identity entry a run is created with. */
class ListsNoFields extends InMemoryStore {
  override readonly persistedRunRecordFields: ReadonlySet<LoadBearingRunRecordField> = new Set();
}
/** Lists no fields and keeps none of them: its `create` leaves the identity entry out. */
class ListsNoFieldsKeepsNone extends ListsNoFields {
  override async create(options: CreateRunOptions): Promise<CreateResult> {
    const { extensionIdentity: _entry, ...rest } = options;
    return super.create(rest);
  }
}
/** Every case of the fidelity contract, each on a fresh store `make` builds (as the testing page
 *  says to): how many there are, and each failure's law and message. */
async function fidelityRun(
  make: () => RunStore,
): Promise<{ cases: number; failures: Array<{ law: string; message: string }> }> {
  const all = () =>
    runStoreFidelityContract({ store: make(), definition: FIDELITY_DEFINITION, stepName: 'work' });
  const cases = all().length;
  const failures: Array<{ law: string; message: string }> = [];
  for (let i = 0; i < cases; i++) {
    const c = all()[i]!;
    await c.run().catch((err: unknown) => {
      failures.push({ law: c.law, message: err instanceof Error ? err.message : String(err) });
    });
  }
  return { cases, failures };
}
/** In `page`'s section `heading` (to the next heading of its level), the cells after the first of
 *  the table row whose first cell is `first`. */
function cellsAfter(page: string, heading: string, first: string): string[] | undefined {
  const text = readFileSync(join(ROOT, page), 'utf8');
  const start = text.indexOf(`\n${heading}\n`);
  const level = /^#+/.exec(heading)![0];
  const rest = start < 0 ? '' : text.slice(start + heading.length + 2);
  const next = rest.search(new RegExp(`\\n#{1,${level.length}} `));
  const line = (next < 0 ? rest : rest.slice(0, next))
    .split('\n')
    .find((l) => l.startsWith('|') && l.split('|')[1]?.trim() === first);
  return line
    ?.split('|')
    .slice(2, -1)
    .map((c) => c.trim());
}

describe('#872 (b1) B11 — testing-package.md: the fidelity laws', () => {
  it('the law table names EVIDENCE_WRITE_ORDER, and (ride-along) SUPPLIER_ROUND_TRIPS and EVIDENCE_KEEPS_ANSWER_FACTS', async () => {
    for (const row of [
      '| `SUPPLIER_ROUND_TRIPS` | An evidence entry written with who supplied its input (`supplied_by`) comes back with it, and one written without comes back without one, never with a supplier the store made up. |',
      "| `EVIDENCE_KEEPS_ANSWER_FACTS` | A gate answer's entry comes back with how the answer arrived — the route its door declared with what showed the question (`answer`), the program that recorded it (`driven_by`), whether the door asked the user's app to ask the person (`client_prompt_requested`) and the transport's principal (`principal`) — each exactly, typed absences included. |",
      "| `EVIDENCE_WRITE_ORDER` | A run's evidence, written in three separate writes, comes back in the order it was written. Added after version 0.48.0. |",
    ])
      claim(PAGE, row);
    const { RUN_STORE_FIDELITY_LAWS } = await import('./index.js');
    // (a) red when a row names a law the contract does not export; (b) prints the law list.
    expect(RUN_STORE_FIDELITY_LAWS).toEqual(
      expect.arrayContaining([
        'SUPPLIER_ROUND_TRIPS',
        'EVIDENCE_KEEPS_ANSWER_FACTS',
        'EVIDENCE_WRITE_ORDER',
      ]),
    );
  });

  it('#872 (b1) correction 1 (AC6): the contracts table’s runStoreFidelityContract row — its laws and cases DERIVED by running the contract against InMemoryStore; #616 PR-1a unit 16a: and core-library.md’s three runs, each store’s cases and failures and the failure it shows', async () => {
    const row = readFileSync(join(ROOT, PAGE), 'utf8')
      .split('\n')
      .find((line) => /^\| `runStoreFidelityContract` +\|/.test(line));
    const cells = (row ?? '').split('|').map((cell) => cell.trim());
    const cases = runStoreFidelityContract({
      store: new InMemoryStore(),
      definition: {
        id: 'w',
        name: 'w',
        version: 1,
        steps: { work: { description: 'W.', execution: 'agent', depends_on: [] } },
      },
      stepName: 'work',
    });
    // (a) red when the row's laws or cases differ from the contract's (the page at #916's 6 / 13);
    //     (b) prints the row's two cells and the two counts.
    expect({ laws: cells[3], cases: cells[4] }).toEqual({
      laws: String(RUN_STORE_FIDELITY_LAWS.length),
      cases: `${cases.length}, with \`InMemoryStore\``,
    });
    // #616 PR-2c c4-i: the table's note names the fidelity contract's skips on this store. (a) red
    // when the number drifts from the cases the contract registers as skipped; (b) prints the
    // sentence.
    claim(
      PAGE,
      `the ${cases.filter((c) => c.skipped === true).length} the fidelity contract reports as skipped for \`InMemoryStore\``,
    );
    // #616 PR-1a unit 16a: core-library.md's table, run. (a) red when a row's cases or failures
    // differ from the run of its store (the 9 / 9 / 1 this unit found stale), or the failure shown is
    // not the dishonest copy's one failure; (b) prints the page's cells beside the run's counts, and
    // the block beside the failure.
    const runs = {
      '`InMemoryStore`': await fidelityRun(() => new InMemoryStore()),
      'A copy that lists `capability_blocks` and drops it on `update`': await fidelityRun(
        () => new DropsCapabilityBlocks(),
      ),
      'A copy that lists no fields and does not keep the identity entry': await fidelityRun(
        () => new ListsNoFieldsKeepsNone(),
      ),
    };
    const page = Object.fromEntries(
      Object.keys(runs).map((label) => [label, cellsAfter(CORE_PAGE, '## Check a store', label)]),
    );
    const run = Object.fromEntries(
      Object.entries(runs).map(([label, r]) => [
        label,
        [String(r.cases), String(r.failures.length)],
      ]),
    );
    expect(page).toEqual(run);
    claim(CORE_PAGE, '`runStoreFidelityContract` was run on 3 stores:');
    const [failure] =
      runs['A copy that lists `capability_blocks` and drops it on `update`'].failures;
    expect(block(CORE_PAGE, 'DISHONEST').filter((l) => l !== '')).toEqual([
      `${failure?.law} — ${failure?.message.slice(0, failure.message.indexOf(' wrote:'))} …`,
    ]);
  });
});

describe('#616 PR-1a unit 16a — testing-package.md: the fidelity contract', () => {
  it('the law table names CREATE_REPORTS_CREATED, with its four cases', () => {
    // The behaviour: in-memory-store.test.ts, "#616 PR-1a unit 16a — CREATE_REPORTS_CREATED fails
    // the store that misreports created" (each branch, each conjunct), and every wiring's
    // `conforms to CREATE_REPORTS_CREATED` (InMemoryStore; SqliteRunStore in store-sqlite).
    claim(
      PAGE,
      "| `CREATE_REPORTS_CREATED` | A create says whether it made a new run. One with no idempotency key, one with a key no run holds, and one with `onTerminalMatch: 'rerun'` over an ended run report `created: true`; the last one makes a new run, with a different id, whose `rerun_of` names the run it replaces, both in the create's result and when `get` reads the new run back. A second create with the same key while the first run is live reports `created: false` and returns that run. A create resolves `{ record, at, created }`: a store that resolves another shape fails the case. One case for each of the four. Added after version 0.48.0. |",
    );
    // (a) red when the law has another number of cases than the four the row says; (b) prints the
    //     count.
    const cases = runStoreFidelityContract({
      store: new InMemoryStore(),
      definition: FIDELITY_DEFINITION,
      stepName: 'work',
    }).filter((c) => c.law === 'CREATE_REPORTS_CREATED');
    expect(cases.length).toBe(4);
  });

  it('a store that lists no fields gets one FIDELITY_HONESTY case: the identity entry it was created with — DERIVED from the run', async () => {
    // (a) red when a store that lists no fields gets another number of FIDELITY_HONESTY cases than
    //     the one the sentence says, or that case does not fail a store that keeps the entry, or
    //     fails one that keeps none; (b) prints the count and each store's failures.
    const honesty = runStoreFidelityContract({
      store: new ListsNoFields(),
      definition: FIDELITY_DEFINITION,
      stepName: 'work',
    }).filter((c) => c.law === 'FIDELITY_HONESTY');
    const keepsEntry = await fidelityRun(() => new ListsNoFields());
    const keepsNone = await fidelityRun(() => new ListsNoFieldsKeepsNone());
    expect({
      honestyCases: honesty.length,
      keepsEntry: keepsEntry.failures,
      keepsNone: keepsNone.failures,
    }).toEqual({
      honestyCases: 1,
      keepsEntry: [
        {
          law: 'FIDELITY_HONESTY',
          message: expect.stringMatching(
            /^store does not declare persistedRunRecordFields includes 'extension_identity', but create's start entry read back as /,
          ),
        },
      ],
      keepsNone: [],
    });
    claim(
      PAGE,
      'A store that lists no fields gets one `FIDELITY_HONESTY` case: an identity entry a run is created with (`extension_identity`) must not come back, since the store does not list that field.',
    );
  });
});

describe('#616 PR-2c c4-i — testing-package.md: the scan laws, and the in-memory store’s since', () => {
  it('the law table names SCAN_PAGES_EVERY_RECORD_ONCE and SCAN_FILTERS_HOLD, and the InMemoryStore section says its since is the epoch', () => {
    // The behaviour: each law's `conforms to` cell (in-memory-store.test.ts; store-sqlite's
    // contract-fidelity-616.test.ts) and in-memory-store.test.ts's "#616 PR-2c c4-i" cells (the
    // epoch since, read without the clock). (a) red when a row or the sentence is reworded or
    // removed; (b) prints the sentence.
    for (const sentence of [
      '| `SCAN_PAGES_EVERY_RECORD_ONCE` | Across the pages of one scan, every record present for the whole scan comes back exactly once, in the order of the ids Realm mints; only a full page carries `next_after`; a `pageSize` of 0, more than 1,000 or not a whole number is refused. |',
      '| `SCAN_FILTERS_HOLD` | Each filter field selects exactly the records it matches — `workflow`, `phase`, `terminal`, `key` (with `workflow`), `created_since`, `updated_since` — and `key` without `workflow` is refused. |',
      'Its `resolveKey` and `tombstonesSince` answer `since` as `1970-01-01T00:00:00.000Z`: a store that never deletes a run has forgotten nothing.',
    ])
      claim(PAGE, sentence);
  });

  it('the law table names the three purge laws and PURGE_CAPABILITY_WIRED, the adapter table its purge field, and the counts note why InMemoryStore skips cases', () => {
    // The behaviour: store-sqlite's contract-fidelity-616.test.ts (`conforms to` each law, with the
    // store's own `deleteAllForRun` as the adapter's purge) and in-memory-store.test.ts's "#616 PR-2c
    // c4-i — the purge laws" cells (the skipped registrations; the four mis-wired adapters); the two
    // numbers in the note are pinned beside the counts they state (here and in the cli's
    // docs-715b.test.ts). (a) red when a row or a reason is reworded or removed; (b) prints it.
    for (const sentence of [
      "| `KEY_RESOLVES_THREE_WAYS` | `resolveKey` answers `unseen`, with an ISO `since`, for a key no run has carried; `held`, with the run's id, for a keyed run; and — on a store with `purgesRuns: true` — `purged`, listing that run and the time it was deleted, after the contract ended the only run carrying the key and the adapter's `purge` removed it. |",
      "| `PURGED_RUNS_SCAN_AS_TOMBSTONES` | On a store with `purgesRuns: true`, after the adapter's `purge` deleted an ended run, a `scan` with `include_purged` yields it as `{ kind: 'purged' }` and not as `{ kind: 'run' }`, and a `scan` without `include_purged` does not yield it at all. |",
      '| `HORIZON_BELOW_TOMBSTONES` | On a store with `purgesRuns: true`, `tombstonesSince()` is an ISO instant at or before every `purged_at` a scan or `resolveKey` lists. |',
      '| `PURGE_CAPABILITY_WIRED` | `purgesRuns` is `true` or `false` and agrees with the adapter: `true` with a `purge` supplied, `false` without one. A disagreement fails with a message beginning `ADAPTER_WIRING:`; it never skips. |',
      "| `purge` | A function that deletes one ended run by id and leaves its tombstone, for a store with `purgesRuns: true`; the contract ends the run before it calls it. Leave it out for a store that never deletes a run: the purge laws' cases are then registered as skipped, and `PURGE_CAPABILITY_WIRED` fails a store whose `purgesRuns` disagrees with this field. |",
      'reports as skipped for `InMemoryStore` (it keeps claims, so the no-claims case does not apply)',
      "reports as skipped for `InMemoryStore` (it never deletes a run, so the purge laws' cases are skipped, and this run gives the contract no `save`, so the memory import law's cases are skipped).",
    ])
      claim(PAGE, sentence);
  });
});
