// replaced-built-ins-828.test.ts — #828 unit 3b (prompt feat-828-u3b-replies-say-replacement.md rev
// 2.1, checks 1–7): every reply of a call says when a step's code replaced one of Realm's built-ins —
// the list `replaced_built_ins` ({ step, kind, name }, one per step, in the order of the first entry)
// and one line per entry at the end of the engine's warnings:
//   Step '<step>' was served by <phrase>.
//
// Every cell runs the BUILT `realm` on real runs: a project folder registered by `realm workflow
// register`, its module replacing Realm's `check_quotes`, driven over stdio by `realm mcp
// --extensions-module`, by `realm run advance` and by `realm run drain`. Two cells run in this process
// what those commands run, because no command line reaches them in a test's time: the withheld-values
// server (check 7: `realm mcp`'s own construction, with a disclosure provider that throws) and the
// gate's expiry timer (check 6: the timer a waiting `realm workflow run` schedules, on the real store
// and clock). Names, paths and data are synthetic. Every assertion carries (1) the change that turns it
// red and (2) what it prints when it fails.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createRealmMcpServer } from '@sensigo/realm-mcp';
import {
  makeProjectProviders,
  loadProjectExtensions,
} from '../extensions/load-project-extensions.js';
import { scheduleGateExpiryTimer } from '../agent/gate/gate-expiry-timer.js';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../../../..');
const CLI = join(HERE, '../../dist/index.js');

type Json = Record<string, unknown>;
type Reply = Json & {
  status?: string;
  warnings?: string[];
  replaced_built_ins?: Array<{ step: string; kind: string; name: string }>;
};
type Call = (tool: string, args: Json) => Promise<Reply>;

/** sha256 of a file, computed here, not read from the record. */
const sha = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');

/** The project module: `make_doc`, and a `check_quotes` in place of Realm's own that finds every
 *  quote — or fails for good (a plain `Error` is not retried) when the run's params say `fail: true`. */
const MODULE = [
  'export default { handlers: {',
  "  make_doc: { id: 'make_doc', execute: async () => ({ data: { text: 'The rent is 1,200 EUR.', candidates: [{ field: 'rent', value: '1,200 EUR', quote: 'The rent is 1,200 EUR.' }] } }) },",
  "  check_quotes: { id: 'check_quotes', execute: async (_inputs, ctx) => {",
  "    if (ctx.run_params.fail === true) throw new Error('the fictional ledger is locked');",
  '    return { data: { all_found: true } };',
  '  } },',
  '} };',
  '',
].join('\n');

/** The same project's module with no replacement: `make_doc` only (a name no built-in has). */
const PLAIN_MODULE = [
  'export default { handlers: {',
  "  make_doc: { id: 'make_doc', execute: async () => ({ data: { text: 'The rent is 1,200 EUR.', candidates: [{ field: 'rent', value: '1,200 EUR', quote: 'The rent is 1,200 EUR.' }] } }) },",
  '} };',
  '',
].join('\n');

/** The workflow's head: its id, and a `fail` param. No `extensions:` line: the code comes from
 *  `--extensions-module`. */
const head = (id: string): string[] => [
  `id: ${id}`,
  `name: ${id}`,
  'version: 1',
  'params_schema:',
  '  type: object',
  '  properties:',
  '    fail: { type: boolean }',
  'steps:',
];

/** An agent step. */
const agent = (name: string, after: string[] = []): string[] => [
  `  ${name}:`,
  `    description: The agent's step ${name}.`,
  '    execution: agent',
  ...(after.length > 0 ? [`    depends_on: [${after.join(', ')}]`] : []),
];

/** An auto step running `check_quotes` (Realm's name), reading `source`'s output. */
const quotes = (name: string, after: string[], source: string): string[] => [
  `  ${name}:`,
  '    description: Check the quotes.',
  '    execution: auto',
  '    handler: check_quotes',
  ...(after.length > 0 ? [`    depends_on: [${after.join(', ')}]`] : []),
  '    config:',
  `      source_step: ${source}`,
  '      source_field: text',
  `      candidates_step: ${source}`,
  '      candidates_field: candidates',
];

/** A bare auto step: no code. */
const bare = (name: string, after: string[]): string[] => [
  `  ${name}:`,
  '    description: Tidy up.',
  '    execution: auto',
  `    depends_on: [${after.join(', ')}]`,
];

/** The project's own `make_doc`. */
const makeDoc = (after: string[] = []): string[] => [
  '  make_doc:',
  '    description: Make a fictional document.',
  '    execution: auto',
  '    handler: make_doc',
  ...(after.length > 0 ? [`    depends_on: [${after.join(', ')}]`] : []),
];

/** A question: `ship` or `hold`, with an expiry when given. */
const question = (
  name: string,
  after: string[],
  expiry?: { on_expiry: 'settle_default' | 'abort' },
): string[] => [
  `  ${name}:`,
  '    description: A person decides whether the letter goes out.',
  '    execution: auto',
  '    trust: human_confirmed',
  ...(after.length > 0 ? [`    depends_on: [${after.join(', ')}]`] : []),
  '    gate:',
  '      choices: [ship, hold]',
  ...(expiry === undefined
    ? []
    : [
        '      timeout_seconds: 1',
        `      on_expiry: ${expiry.on_expiry}`,
        ...(expiry.on_expiry === 'settle_default' ? ['      default_choice: ship'] : []),
      ]),
];

/** A cleanup step running `check_quotes` after every ending. */
const cleanup = (name: string): string[] => [
  `  ${name}:`,
  '    description: Clean up.',
  '    execution: finalizer',
  '    handler: check_quotes',
  '    on_outcome: always',
];

const yaml = (id: string, ...steps: string[][]): string =>
  [...head(id), ...steps.flat(), ''].join('\n');

/** The crown: an agent step, the replaced `check_quotes` step, a bare auto step, an agent step. */
const CROWN = yaml(
  'u3b-crown',
  agent('draft'),
  quotes('quote_check', ['draft'], 'draft'),
  bare('tidy', ['quote_check']),
  agent('review', ['tidy']),
);

/** The agent's answer to `draft`: the document and the values found in it. */
const DRAFT = {
  text: 'The rent is 1,200 EUR.',
  candidates: [{ field: 'rent', value: '1,200 EUR', quote: 'The rent is 1,200 EUR.' }],
};

describe(
  '#828 unit 3b — replies list the steps whose code replaced a built-in',
  { timeout: 240_000 },
  () => {
    let h: TempHome & { readonly root: string };
    const homes: Array<TempHome & { readonly root: string }> = [];
    const folders: string[] = [];
    const closers: Array<() => Promise<void>> = [];

    beforeEach(async () => {
      h = await makeTempHome();
      homes.push(h);
    });
    afterEach(async () => {
      for (const close of closers.splice(0)) await close();
      for (const one of homes.splice(0).reverse()) await one.cleanup();
      for (const d of folders.splice(0)) rmSync(d, { recursive: true, force: true });
    });

    /** The child processes' environment: the home, and nothing of this machine's but PATH. */
    const envOf = (home: string): Record<string, string> => ({
      PATH: process.env['PATH'] ?? '',
      HOME: home,
      NO_COLOR: '1',
      REALM_OPERATOR: 'tester',
    });

    /** The built `realm` on this test's home, from `cwd`. */
    function realm(args: string[], cwd: string): { code: number | null; out: string } {
      const r = spawnSync(process.execPath, [CLI, ...args], {
        cwd,
        env: envOf(h.root),
        encoding: 'utf8',
        timeout: 120_000,
      });
      return { code: r.status, out: `${r.stdout}${r.stderr}` };
    }

    /** A project folder outside the home: `workflow.yaml`, `ext/<file>`, the repo's `node_modules`,
     *  registered by the built `realm`. Returns the folder and the module's path. */
    function project(text: string, moduleText = MODULE): { dir: string; module: string } {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), 'realm-828-u3b-proj-')));
      folders.push(dir);
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
      symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'));
      mkdirSync(join(dir, 'ext'), { recursive: true });
      const module = join(dir, 'ext', 'cq.mjs');
      writeFileSync(module, moduleText);
      writeFileSync(join(dir, 'workflow.yaml'), text);
      const reg = realm(['workflow', 'register', './'], dir);
      if (reg.code !== 0) throw new Error(`fixture: register failed:\n${reg.out}`);
      return { dir, module };
    }

    /** The line a reply carries for `step` served by `module` through `--extensions-module`, written
     *  out here from the words of the prompt's Words 1 (not composed by the code under test). */
    const lineOf = (step: string, module: string): string =>
      `Step '${step}' was served by the module ${module} passed by --extensions-module (entry file sha256 ${sha(module).slice(0, 12)}), in place of Realm's built-in handler 'check_quotes'.`;

    /** The lines of a reply's warnings that say a step was served (none of Realm's other warnings
     *  opens so). */
    const servedLines = (reply: Reply): string[] =>
      (reply.warnings ?? []).filter((w) => w.startsWith('Step ') && w.includes(' was served by '));

    /** The built `realm mcp` with `args`, over stdio, from `cwd`; with `answer`, a client whose app
     *  shows forms: it answers each with that choice, or declines the forms `answer` lists by number
     *  (from 0) and answers the others with its `choice`. */
    async function mcp(
      args: string[],
      cwd: string,
      answer?: string | { choice: string; declined: number[] },
    ): Promise<Call> {
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [CLI, 'mcp', ...args],
        env: envOf(h.root),
        cwd,
        stderr: 'pipe',
      });
      const client = new Client(
        { name: 'replaced-built-ins-828', version: '0' },
        answer !== undefined ? { capabilities: { elicitation: { form: {} } } } : {},
      );
      if (answer !== undefined) {
        const { choice, declined } =
          typeof answer === 'string' ? { choice: answer, declined: [] } : answer;
        let forms = 0;
        client.setRequestHandler(ElicitRequestSchema, async () =>
          declined.includes(forms++)
            ? { action: 'decline' as const }
            : { action: 'accept' as const, content: { choice } },
        );
      }
      await client.connect(transport);
      closers.push(() => client.close());
      return async (tool, args) => {
        const raw = (await client.callTool({ name: tool, arguments: args }, undefined, {
          timeout: 120_000,
        })) as { content: Array<{ text?: string }> };
        return JSON.parse(raw.content[0]?.text ?? '{}') as Reply;
      };
    }

    /** The next action a reply names: its tool and the arguments it says to call it with. */
    const nextOf = (reply: Reply): { tool: string; call_with: Json } | undefined =>
      (
        reply['next_actions'] as
          Array<{ instruction: { tool: string; call_with: Json } | null }> | undefined
      )?.[0]?.instruction ?? undefined;

    // Check 1, the crown: one call runs a chain through the replaced step.
    it('check 1: execute_step on the first agent step lists quote_check once, with its line, word for word', async () => {
      const { dir, module } = project(CROWN);
      const call = await mcp(['--extensions-module', module], dir);
      const started = await call('start_run', { workflow_id: 'u3b-crown' });
      const runId = String(started['run_id']);
      const reply = await call('execute_step', { run_id: runId, command: 'draft', params: DRAFT });
      const chained = (
        (reply['chained_auto_steps'] as Array<{ step: string }> | undefined) ?? []
      ).map((c) => c.step);
      // (1) red when the list is taken from the reply's own `evidence` (the last auto step's entries
      //     only: quote_check is missing), when an entry is kept per evidence entry, or when the line's
      //     words change; (2) prints the status, the chain, the member and the served lines.
      expect({
        status: reply.status,
        chained,
        replaced: reply.replaced_built_ins,
        lines: servedLines(reply),
        next: nextOf(reply)?.call_with['command'],
      }).toEqual({
        status: 'ok',
        chained: ['quote_check', 'tidy'],
        replaced: [{ step: 'quote_check', kind: 'handler', name: 'check_quotes' }],
        lines: [lineOf('quote_check', module)],
        next: 'review',
      });
    });

    // Check 2, no replacement: Realm's own check_quotes, and the project's own handler under a name no
    // built-in has.
    it('check 2: with no replacement no reply carries the member or a line', async () => {
      const { dir, module } = project(
        yaml(
          'u3b-plain',
          agent('draft'),
          makeDoc(['draft']),
          quotes('quote_check', ['make_doc'], 'make_doc'),
          bare('tidy', ['quote_check']),
          agent('review', ['tidy']),
        ),
        PLAIN_MODULE,
      );
      const call = await mcp(['--extensions-module', module], dir);
      const started = await call('start_run', { workflow_id: 'u3b-plain' });
      const runId = String(started['run_id']);
      const stepped = await call('execute_step', {
        run_id: runId,
        command: 'draft',
        params: DRAFT,
      });
      const advanced = await call('advance_run', { run_id: runId });
      const replies = { started, stepped, advanced };
      // (1) red when a line is written for every code step whose phrase is returned (the project's
      //     make_doc gets one), or the member is set when empty; (2) prints each reply's member and
      //     served lines, and the chain that ran.
      expect({
        chained: ((stepped['chained_auto_steps'] as Array<{ step: string }> | undefined) ?? []).map(
          (c) => c.step,
        ),
        members: Object.fromEntries(
          Object.entries(replies).map(([k, r]) => [k, 'replaced_built_ins' in r]),
        ),
        lines: Object.fromEntries(Object.entries(replies).map(([k, r]) => [k, servedLines(r)])),
        // The project's code did run in this call: the line's break has something to say.
        made: stepped.status,
      }).toEqual({
        chained: ['make_doc', 'quote_check', 'tidy'],
        members: { started: false, stepped: false, advanced: false },
        lines: { started: [], stepped: [], advanced: [] },
        made: 'ok',
      });
    });

    // Check 3: every family and path, one cell each.
    describe('check 3: every reply family and path', () => {
      it('the error reply: the replaced step fails for good', async () => {
        const { dir, module } = project(CROWN);
        const call = await mcp(['--extensions-module', module], dir);
        const started = await call('start_run', {
          workflow_id: 'u3b-crown',
          params: { fail: true },
        });
        const reply = await call('execute_step', {
          run_id: String(started['run_id']),
          command: 'draft',
          params: DRAFT,
        });
        // (1) red when the error reply carries no member or line (the list made only on success);
        //     (2) prints the status, the member and the served lines.
        expect({
          status: reply.status,
          replaced: reply.replaced_built_ins,
          lines: servedLines(reply),
        }).toEqual({
          status: 'error',
          replaced: [{ step: 'quote_check', kind: 'handler', name: 'check_quotes' }],
          lines: [lineOf('quote_check', module)],
        });
      });

      it('confirm_required: a question opens after the replaced step', async () => {
        const { dir, module } = project(
          yaml(
            'u3b-ask-after',
            agent('draft'),
            quotes('quote_check', ['draft'], 'draft'),
            question('approve', ['quote_check']),
            agent('review', ['approve']),
          ),
        );
        const call = await mcp(['--extensions-module', module, '--gate-answers', 'permitted'], dir);
        const started = await call('start_run', { workflow_id: 'u3b-ask-after' });
        const reply = await call('execute_step', {
          run_id: String(started['run_id']),
          command: 'draft',
          params: DRAFT,
        });
        // (1) red when the reply that ends at the question carries no member or line; (2) prints the
        //     status, the member and the served lines.
        expect({
          status: reply.status,
          replaced: reply.replaced_built_ins,
          lines: servedLines(reply),
        }).toEqual({
          status: 'confirm_required',
          replaced: [{ step: 'quote_check', kind: 'handler', name: 'check_quotes' }],
          lines: [lineOf('quote_check', module)],
        });
      });

      /** A run of `draft`, a question, then the replaced step: the question is open. */
      async function askedBefore(args: string[] = []) {
        const { dir, module } = project(
          yaml(
            'u3b-ask-before',
            agent('draft'),
            question('approve', ['draft']),
            quotes('quote_check', ['approve'], 'draft'),
            agent('review', ['quote_check']),
          ),
        );
        const call = await mcp(
          ['--extensions-module', module, '--gate-answers', 'permitted', ...args],
          dir,
        );
        const started = await call('start_run', { workflow_id: 'u3b-ask-before' });
        const runId = String(started['run_id']);
        const asked = await call('execute_step', {
          run_id: runId,
          command: 'draft',
          params: DRAFT,
        });
        return { dir, module, call, runId, asked };
      }

      it('submit_human_response: its carry-on serves the replaced step', async () => {
        const { module, call, asked } = await askedBefore();
        const answer = nextOf(asked);
        const reply = await call(answer?.tool ?? 'submit_human_response', {
          ...answer?.call_with,
          choice: 'ship',
        });
        // (1) red when the list is computed only in executeChain (the answer's reply carries none);
        //     (2) prints the question's status and tool, whether the answer carried on, the member
        //     and the served lines.
        expect({
          asked: [asked.status, answer?.tool, 'claim_token' in (answer?.call_with ?? {})],
          carried: (reply['gate_claim'] as Json | undefined)?.['carried_on'],
          replaced: reply.replaced_built_ins,
          lines: servedLines(reply),
        }).toEqual({
          asked: ['confirm_required', 'submit_human_response', true],
          carried: true,
          replaced: [{ step: 'quote_check', kind: 'handler', name: 'check_quotes' }],
          lines: [lineOf('quote_check', module)],
        });
      });

      it('advance_run: it serves the replaced step after an answer that did not carry on', async () => {
        const { module, call, runId, asked } = await askedBefore();
        const answered = await call('submit_human_response', {
          run_id: runId,
          gate_id: nextOf(asked)?.call_with['gate_id'],
          choice: 'ship',
        });
        const reply = await call('advance_run', { run_id: runId });
        // (1) red when the list is computed only in executeChain (advance_run's reply carries none);
        //     (2) prints the answer's member, advance_run's status, member and served lines.
        expect({
          answered: answered.replaced_built_ins,
          status: reply.status,
          replaced: reply.replaced_built_ins,
          lines: servedLines(reply),
        }).toEqual({
          answered: undefined,
          status: 'ok',
          replaced: [{ step: 'quote_check', kind: 'handler', name: 'check_quotes' }],
          lines: [lineOf('quote_check', module)],
        });
      });

      it('realm run advance prints the line', async () => {
        const { dir, module, call, runId, asked } = await askedBefore();
        await call('submit_human_response', {
          run_id: runId,
          gate_id: nextOf(asked)?.call_with['gate_id'],
          choice: 'ship',
        });
        const advanced = realm(['run', 'advance', runId, '--extensions-module', module], dir);
        // (1) red when the list is computed only in executeChain (core's advanceRun, which the command
        //     runs, adds no line); (2) prints the command's exit code and output.
        expect({
          code: advanced.code,
          line: advanced.out.split('\n').filter((l) => l.includes(' was served by ')),
        }).toEqual({ code: 0, line: [`⚠ ${lineOf('quote_check', module)}`] });
      });

      it('start_run: its auto steps serve the replaced step', async () => {
        const { dir, module } = project(
          yaml(
            'u3b-start',
            makeDoc(),
            quotes('quote_check', ['make_doc'], 'make_doc'),
            agent('review', ['quote_check']),
          ),
        );
        const call = await mcp(['--extensions-module', module], dir);
        const reply = await call('start_run', { workflow_id: 'u3b-start' });
        // (1) red when the list is computed only in executeChain (start_run's advance carries none);
        //     (2) prints the status, the member and the served lines.
        expect({
          status: reply.status,
          replaced: reply.replaced_built_ins,
          lines: servedLines(reply),
        }).toEqual({
          status: 'ok',
          replaced: [{ step: 'quote_check', kind: 'handler', name: 'check_quotes' }],
          lines: [lineOf('quote_check', module)],
        });
      });

      it('an expired question settled by its default, then the replaced step, in one advance_run', async () => {
        const { dir, module } = project(
          yaml(
            'u3b-expired',
            question('approve', [], { on_expiry: 'settle_default' }),
            quotes('quote_check', ['approve'], 'approve'),
            agent('review', ['quote_check']),
          ),
        );
        const call = await mcp(['--extensions-module', module], dir);
        const started = await call('start_run', { workflow_id: 'u3b-expired' });
        // The question's time is one second; wait it out.
        await new Promise((r) => setTimeout(r, 1500));
        const reply = await call('advance_run', { run_id: String(started['run_id']) });
        // (1) red when the list is computed only in executeChain, or the window opens after the
        //     expiry is carried out; (2) prints the start's status, advance's status, the chain, the
        //     member and the served lines.
        expect({
          started: started.status,
          status: reply.status,
          chained: ((reply['chained_auto_steps'] as Array<{ step: string }> | undefined) ?? []).map(
            (c) => c.step,
          ),
          replaced: reply.replaced_built_ins,
          lines: servedLines(reply),
        }).toEqual({
          started: 'confirm_required',
          status: 'ok',
          chained: expect.arrayContaining(['quote_check']),
          replaced: [{ step: 'quote_check', kind: 'handler', name: 'check_quotes' }],
          lines: [lineOf('quote_check', module)],
        });
      });
    });

    // Check 4: the form path — two engine calls, one reply.
    it('check 4: the opening call serves the replaced step, the form is answered, the one reply lists it', async () => {
      const { dir, module } = project(
        yaml(
          'u3b-form',
          agent('draft'),
          quotes('quote_check', ['draft'], 'draft'),
          question('approve', ['quote_check']),
          agent('review', ['approve']),
        ),
      );
      const call = await mcp(['--extensions-module', module], dir, 'ship');
      const started = await call('start_run', { workflow_id: 'u3b-form' });
      const reply = await call('execute_step', {
        run_id: String(started['run_id']),
        command: 'draft',
        params: DRAFT,
      });
      // (1) red when replyAfterForm drops the opening call's list (the answer's reply has none), or
      //     the line is said twice; (2) prints the status, the next step, the member and the lines.
      expect({
        status: reply.status,
        next: nextOf(reply)?.call_with['command'],
        replaced: reply.replaced_built_ins,
        lines: servedLines(reply),
      }).toEqual({
        status: 'ok',
        next: 'review',
        replaced: [{ step: 'quote_check', kind: 'handler', name: 'check_quotes' }],
        lines: [lineOf('quote_check', module)],
      });
    });

    // Check 4, present_question: it answers through the same composer. Its answer carries nothing on, so
    // the replaced code it can meet is a cleanup step the answer's ending runs in the same call.
    it('check 4 (present_question): the answer ends the run, its cleanup step is listed with its line', async () => {
      const { dir, module } = project(yaml('u3b-present', question('approve', []), cleanup('fin')));
      // The app declines the form start_run sends, then accepts present_question's.
      const call = await mcp(['--extensions-module', module], dir, {
        choice: 'ship',
        declined: [0],
      });
      const started = await call('start_run', { workflow_id: 'u3b-present' });
      const runId = String(started['run_id']);
      const gateId = (await h.home.runStore.get(runId)).record.pending_gate?.gate_id;
      const reply = await call('present_question', { run_id: runId, gate_id: gateId });
      const { record } = await h.home.runStore.get(runId);
      // (1) red when present_question's reply drops the answer call's list (the composer unchanged), or
      //     the line is said twice; (2) prints the start's status, the run's phase, the cleanup's
      //     status, the member and the served lines.
      expect({
        started: started.status,
        phase: record.run_phase,
        fin: record.finalizer_ledger?.['fin']?.status,
        replaced: reply.replaced_built_ins,
        lines: servedLines(reply),
      }).toEqual({
        started: 'confirm_required',
        phase: 'completed',
        fin: 'completed',
        replaced: [{ step: 'fin', kind: 'handler', name: 'check_quotes' }],
        lines: [lineOf('fin', module)],
      });
    });

    // Check 5: start_run's hand-back when a step cannot run in this program.
    it("check 5: start_run's capability-block hand-back carries the list and the line", async () => {
      const { dir, module } = project(
        yaml('u3b-block', makeDoc(), quotes('quote_check', ['make_doc'], 'make_doc'), [
          '  send:',
          '    description: Send the letter.',
          '    execution: auto',
          '    handler: send_letter',
          '    depends_on: [quote_check]',
        ]),
      );
      const call = await mcp(['--extensions-module', module], dir);
      const reply = await call('start_run', { workflow_id: 'u3b-block' });
      // (1) red when the hand-back is left unchanged (it drops the call's list and line); (2) prints
      //     the status, the blocked step's warning, the member and the served lines.
      expect({
        status: reply.status,
        blocked: (reply.warnings ?? []).some((w) => w.startsWith("Step 'send' is blocked")),
        replaced: reply.replaced_built_ins,
        lines: servedLines(reply),
      }).toEqual({
        status: 'ok',
        blocked: true,
        replaced: [{ step: 'quote_check', kind: 'handler', name: 'check_quotes' }],
        lines: [lineOf('quote_check', module)],
      });
    });

    // Check 6: `realm run drain` and the timer — a cleanup step whose code is the replaced check_quotes.
    describe('check 6: realm run drain and the timer print the line', () => {
      const FIN = yaml('u3b-fin', agent('work'), cleanup('fin'));

      /** A run of FIN that ended with its cleanup step left to run. */
      async function endedWithCleanupOwed(): Promise<string> {
        const { record: run } = await h.home.runStore.create({
          workflowId: 'u3b-fin',
          workflowVersion: 1,
          params: {},
        });
        await h.home.runStore.update({
          ...run,
          run_phase: 'completed',
          terminal_state: true,
          sealed_by: { arm: 'complete' },
          terminal_reason: 'Workflow completed.',
          finalizer_ledger: { fin: { status: 'pending', rank: 0 } },
        });
        return run.id;
      }

      it("realm run drain <run> --force: the single run's drain", async () => {
        const { dir, module } = project(FIN);
        const runId = await endedWithCleanupOwed();
        const drained = realm(
          ['run', 'drain', runId, '--force', '--extensions-module', module],
          dir,
        );
        // (1) red when drainFinalizers' outcome carries no member (nothing to compose a line from);
        //     (2) prints the exit code and the command's output.
        expect({
          code: drained.code,
          line: drained.out.split('\n').filter((l) => l.includes(' was served by ')),
        }).toEqual({ code: 0, line: [`  ⚠ ${lineOf('fin', module)}`] });
      });

      it('realm run drain --all --force: the batch pass', async () => {
        const { dir, module } = project(FIN);
        const runId = await endedWithCleanupOwed();
        const drained = realm(
          ['run', 'drain', '--all', '--force', '--extensions-module', module],
          dir,
        );
        // (1) red when drainFinalizers' outcome carries no member; (2) prints the exit code and output.
        expect({
          code: drained.code,
          line: drained.out.split('\n').filter((l) => l.includes(' was served by ')),
        }).toEqual({ code: 0, line: [`  ⚠ ${runId}: ${lineOf('fin', module)}`] });
      });

      it('realm run drain --all --expired --force: the expired-question pass ends the run and runs its cleanup', async () => {
        const { dir, module } = project(
          yaml(
            'u3b-fin-expired',
            question('approve', [], { on_expiry: 'abort' }),
            agent('work', ['approve']),
            cleanup('fin'),
          ),
        );
        const call = await mcp(['--extensions-module', module], dir);
        const started = await call('start_run', { workflow_id: 'u3b-fin-expired' });
        const runId = String(started['run_id']);
        await new Promise((r) => setTimeout(r, 1500));
        const drained = realm(
          ['run', 'drain', '--all', '--expired', '--force', '--extensions-module', module],
          dir,
        );
        // (1) red when drainFinalizers' outcome carries no member; (2) prints the start's status, the
        //     exit code and the output.
        expect({
          started: started.status,
          code: drained.code,
          line: drained.out.split('\n').filter((l) => l.includes(' was served by ')),
        }).toEqual({
          started: 'confirm_required',
          code: 0,
          line: [`  ⚠ ${runId}: ${lineOf('fin', module)}`],
        });
      });

      it("the timer: an expired question's abort ends the run, its cleanup's line goes to stderr", async () => {
        const { dir, module } = project(
          yaml(
            'u3b-fin-timer',
            question('approve', [], { on_expiry: 'abort' }),
            agent('work', ['approve']),
            cleanup('fin'),
          ),
        );
        const call = await mcp(['--extensions-module', module], dir);
        const started = await call('start_run', { workflow_id: 'u3b-fin-timer' });
        const runId = String(started['run_id']);
        const { record } = await h.home.runStore.get(runId);
        const definition = await h.home.workflowStore.get('u3b-fin-timer');
        // The code the waiting `realm workflow run` loads: the module, as --extensions-module passes it.
        const { registry } = await loadProjectExtensions(definition, { overrideModule: module });
        const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const logged = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        // What the timer printed, taken before the spies are restored (restoring clears them).
        let stderr: string[];
        let stdout: string[];
        try {
          await new Promise<void>((resolve) => {
            scheduleGateExpiryTimer(runId, record.pending_gate!, {
              store: h.home.runStore,
              definition,
              registry,
              onApplied: resolve,
            });
          });
        } finally {
          stderr = warned.mock.calls.map((c) => String(c[0]));
          stdout = logged.mock.calls.map((c) => String(c[0]));
          warned.mockRestore();
          logged.mockRestore();
        }
        const after = await h.home.runStore.get(runId);
        // (1) red when drainFinalizers' outcome carries no member (the timer composes no line); (2)
        //     prints the run's phase, its cleanup's status, whether the timer's own line printed and
        //     the stderr lines that say a step was served.
        expect({
          phase: after.record.run_phase,
          fin: after.record.finalizer_ledger?.['fin']?.status,
          timer: stdout.some((l) => l.startsWith('⏰ ')),
          lines: stderr.filter((l) => l.includes(' was served by ')),
        }).toEqual({
          phase: 'aborted',
          fin: 'completed',
          timer: true,
          lines: [`⚠ ${lineOf('fin', module)}`],
        });
      });
    });

    // Check 7: withheld values — the cross cell for two carriers of one fact.
    it("check 7: when the declared values cannot be read, the line arrives as its shape and the list's entries as they are", async () => {
      const { module } = project(
        yaml(
          'u3b-withheld',
          makeDoc(),
          quotes('quote_check', ['make_doc'], 'make_doc'),
          agent('review', ['quote_check']),
        ),
      );
      // `realm mcp --extensions-module`'s own server, its disclosure provider failing.
      const { registryProvider, priceSourceProvider } = makeProjectProviders(module);
      const server = createRealmMcpServer({
        workflowStore: h.home.workflowStore,
        runStore: h.home.runStore,
        traceBufferStore: h.home.traceBufferStore,
        failedAttemptStore: h.home.failedAttemptStore,
        registryProvider,
        priceSourceProvider,
        disclosureProvider: async () => {
          throw new Error('fixture: the declared values do not load');
        },
      });
      const [ct, st] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'replaced-built-ins-828-withheld', version: '0' });
      await Promise.all([server.connect(st), client.connect(ct)]);
      closers.push(() => client.close());
      const raw = (await client.callTool({
        name: 'start_run',
        arguments: { workflow_id: 'u3b-withheld' },
      })) as { content: Array<{ text?: string }> };
      const reply = JSON.parse(raw.content[0]?.text ?? '{}') as Reply;
      const line = lineOf('quote_check', module);
      const receipt = (reply['disclosure'] ?? {}) as Json;
      // (1) red when the list is classed `bounded` (its entries arrive as shapes, and the receipt names
      //     the list as shaped), or the line arrives as it is (warnings not withheld: the cross cell
      //     has nothing to prove); (2) prints the withheld state, the member, the warnings and the
      //     receipt's shaped paths.
      expect({
        values: [receipt['values'], receipt['values_cause']],
        replaced: reply.replaced_built_ins,
        warnings: reply.warnings,
        shaped: receipt['shaped'],
      }).toEqual({
        values: ['withheld', 'load_failed'],
        // The poorer carrier lost the fact; the list still holds it.
        replaced: [{ step: 'quote_check', kind: 'handler', name: 'check_quotes' }],
        warnings: [`‹string, ${line.length} characters›`],
        shaped: ['warnings', 'context_hint'],
      });
    });
  },
);
