// long-questions.test.ts — long approval questions are shown whole. Each cell runs the BUILT `realm`
// with a stand-in for Slack (a preloaded `fetch` that records every body and answers as
// `chat.postMessage` / `chat.update` answer), so what is asserted is what a person is sent. Every
// assertion names (1) the change that turns it red and (2) prints what it saw: lengths, counts,
// booleans and the made-up texts.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
const FIXTURE_050 = fileURLToPath(new URL('./fixtures/long-question-050.json', import.meta.url));

/** The stand-in: every body logged, answered in the shape Slack's Web API answers these two calls. */
const STUB = `
import { appendFileSync } from 'node:fs';
globalThis.fetch = async (url, init) => {
  appendFileSync(process.env.SLACK_LOG, JSON.stringify({ url: String(url), body: JSON.parse(init.body) }) + '\\n');
  return new Response(JSON.stringify({ ok: true, channel: 'C0TEST', ts: '1700000000.000100' }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
};
`;

interface Block {
  type: string;
  text?: { type: string; text: string };
  expand?: boolean;
  elements?: Array<{ text: string }>;
}

const folders: string[] = [];
const children: ChildProcess[] = [];
const homes: TempHome[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  for (const home of homes.splice(0)) await home.cleanup();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A project folder with a Slack bot (posting only) and the workflow given. */
async function world(workflow: string) {
  const home = await makeTempHome();
  homes.push(home);
  const dir = mkdtempSync(join(tmpdir(), 'realm-longq-'));
  folders.push(dir);
  mkdirSync(join(dir, 'proj'));
  const proj = join(dir, 'proj');
  writeFileSync(join(dir, 'stub.mjs'), STUB);
  writeFileSync(join(proj, 'workflow.yaml'), workflow);
  writeFileSync(
    join(proj, 'realm.yaml'),
    "version: 1\nnotifiers:\n  slack_gate:\n    type: slack\n    config:\n      bot_token: '${secret:SLACK_BOT_TOKEN}'\n      channel_id: C0TEST\n",
  );
  writeFileSync(join(proj, '.env'), 'SLACK_BOT_TOKEN=xoxb-made-up-test-token\n');
  const log = join(dir, 'slack.log');
  const env = {
    PATH: process.env['PATH'] ?? '',
    HOME: home.root,
    NO_COLOR: '1',
    SLACK_LOG: log,
    ANTHROPIC_API_KEY: 'made-up',
  };
  const node = ['--import', pathToFileURL(join(dir, 'stub.mjs')).href, CLI];
  const posts = (): Array<{ url: string; body: { blocks?: Block[] } }> =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .split('\n')
          .filter((l) => l !== '')
          .map((l) => JSON.parse(l) as { url: string; body: { blocks?: Block[] } })
      : [];
  return { home, proj, env, node, posts };
}
type World = Awaited<ReturnType<typeof world>>;

/** `realm workflow register`, so that another command can answer the run. */
const register = (w: World): number | null =>
  spawnSync(process.execPath, [CLI, 'workflow', 'register', 'workflow.yaml'], {
    cwd: w.proj,
    env: w.env,
    timeout: 60_000,
  }).status;

/** `realm agent` up to its waiting question; `out()` is everything it printed so far. */
async function agent(w: World, args: string[]) {
  const child = spawn(process.execPath, [...w.node, 'agent', '--model', 'made-up-model', ...args], {
    cwd: w.proj,
    env: w.env,
  });
  children.push(child);
  let out = '';
  child.stdout.on('data', (d: Buffer) => (out += d.toString()));
  child.stderr.on('data', (d: Buffer) => (out += d.toString()));
  const exited = new Promise<void>((resolve) => child.on('exit', () => resolve()));
  const deadline = Date.now() + 60_000;
  while (!out.includes('Waiting for approval')) {
    if (Date.now() > deadline || child.exitCode !== null) throw new Error(`no question: ${out}`);
    await new Promise((r) => setTimeout(r, 50));
  }
  return { out: () => out, exited };
}

/** The question as `realm agent`'s terminal shows it, its indent taken off. */
const terminalQuestion = (out: string): string => {
  const start = out.indexOf('\n', out.indexOf('⏸  Gate: ')) + 2;
  const end = out.indexOf('  ℹ  Gate notification posted');
  return out.slice(start, end).replace(/^ {3}/gm, '').trimEnd();
};

/** The view's blocks of a question post: all but the header, the route and the cut line's way. */
const viewBlocks = (blocks: Block[]): Block[] =>
  blocks.slice(1, blocks.at(-1)!.type === 'context' ? -2 : -1);
const textsOf = (blocks: Block[]): string[] => viewBlocks(blocks).map((b) => b.text!.text);

/** A gate that shows `message` with a short preview. */
const gateWorkflow = (message: string): string =>
  `id: longq\nname: longq\nversion: 1\nsteps:\n  ask:\n    description: Ask.\n    execution: auto\n    display: Reviewed.\n    trust: human_confirmed\n    gate:\n      choices: [approve, reject]\n      message: ${JSON.stringify(message)}\n`;

/** A gate on a file read: the step's output, and so the preview, is the file. */
const FILE_WORKFLOW = `id: longq\nname: longq\nversion: 1\nservices:\n  files:\n    adapter: filesystem\n    trust: engine_delivered\nsteps:\n  load:\n    description: Load.\n    execution: auto\n    uses_service: files\n    operation: read\n    input_map:\n      path: run.params.path\n    trust: human_confirmed\n    gate:\n      choices: [approve, reject]\n      message: Approve the report?\n`;

const CUT = /\[Cut when this question opened: the first (\d+) of (\d+) characters are shown\./;
const CHECK_TIMEOUT = 180_000;

const FINDINGS = Array.from(
  { length: 30 },
  (_, i) =>
    `Finding ${String(i + 1).padStart(2, '0')}: clause ${i + 1} lets the supplier end the contract on seven days' notice; check section 12 before signing.`,
);

describe('long approval questions are shown whole', () => {
  it(
    'check 1: thirty findings are whole in the Slack post, its closing update, the terminal and the form, a finding’s line never broken',
    async () => {
      const question = `Send it anyway?\n\n${FINDINGS.join('\n')}`;
      const w = await world(gateWorkflow('{{ run.params.question }}'));
      register(w);
      const driven = await agent(w, [
        '--workflow',
        'workflow.yaml',
        '--params',
        JSON.stringify({ question }),
      ]);
      const terminal = terminalQuestion(driven.out());
      const posted = w.posts()[0]!.body.blocks!;
      const texts = textsOf(posted);
      // (1) red when the room is the old 600 (the sentence appears), the view is one block (past
      //     3,000), or a split falls inside a line (a finding in no block); (2) prints the lengths,
      //     the count of whole findings and booleans.
      expect({
        length: question.length > 3000,
        whole: texts.join(''),
        cut: texts.join('').includes('[Cut'),
        longest: Math.max(...texts.map((t) => t.length)) <= 3000,
        blocks: texts.length,
        findings: FINDINGS.filter((f) => texts.some((t) => t.includes(f))).length,
        expanded: viewBlocks(posted).every((b) => b.expand === true),
        terminal: terminal.startsWith(question) && !terminal.includes('[Cut'),
      }).toEqual({
        length: true,
        whole: `${question}\n\nReviewed.`,
        cut: false,
        longest: true,
        blocks: 2,
        findings: 30,
        expanded: true,
        terminal: true,
      });

      // The question closed from a terminal: the post's update carries the same view blocks.
      const ids = /realm run respond (\S+) --gate (\S+)/.exec(driven.out())!;
      const answered = spawnSync(
        process.execPath,
        [CLI, 'run', 'respond', ids[1]!, '--gate', ids[2]!, '--choice', 'approve'],
        { cwd: w.proj, env: w.env, encoding: 'utf8', timeout: 60_000 },
      );
      await driven.exited;
      const update = w.posts().find((p) => p.url.endsWith('/chat.update'));
      // (1) red when the update composes its blocks another way, or keeps only the first view
      //     block; (2) prints the exit code and booleans.
      expect({
        answered: answered.status,
        view: update !== undefined && textsOf(update.body.blocks!).join('') === texts.join(''),
      }).toEqual({ answered: 0, view: true });

      // The assistant's form: `present_question` over `realm mcp`, the form's message captured.
      const form = await world(gateWorkflow('{{ run.params.question }}'));
      register(form);
      const client = new Client(
        { name: 'longq', version: '1' },
        { capabilities: { elicitation: { form: {} } } },
      );
      const shown: string[] = [];
      client.setRequestHandler(ElicitRequestSchema, async (request) => {
        shown.push(request.params.message);
        return { action: 'cancel' as const };
      });
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [CLI, 'mcp'],
          cwd: form.proj,
          env: form.env,
        }),
      );
      try {
        const call = async (name: string, args: Record<string, unknown>) => {
          const result = await client.callTool({ name, arguments: args });
          return JSON.parse((result.content as Array<{ text: string }>)[0]!.text) as {
            run_id: string;
            gate?: { gate_id: string };
          };
        };
        const started = await call('start_run', {
          workflow_id: 'longq',
          params: { question },
        });
        if (shown.length === 0) {
          await call('present_question', {
            run_id: started.run_id,
            gate_id: started.gate!.gate_id,
          });
        }
      } finally {
        await client.close();
      }
      // (1) red when the form's question is cut; (2) prints the lengths and booleans.
      expect({
        forms: shown.length,
        whole: shown[0]?.includes(question) ?? false,
        cut: shown[0]?.includes('[Cut') ?? true,
      }).toEqual({ forms: 1, whole: true, cut: false });
    },
    CHECK_TIMEOUT,
  );

  it(
    'check 2: a question full of `<`, `>`, `&` and code marks is at most 3,000 a block and 12,000 in all, no escape parted',
    async () => {
      const question = '<a && b> ```&&&<<>>\n'.repeat(200); // 4,000 characters
      const w = await world(gateWorkflow('{{ run.params.question }}'));
      await agent(w, ['--workflow', 'workflow.yaml', '--params', JSON.stringify({ question })]);
      const texts = textsOf(w.posts()[0]!.body.blocks!);
      // (1) red when the room counts plain characters (the whole 4,000 posted, past 12,000
      //     escaped), or a block ends inside `&amp;`; (2) prints the lengths and booleans.
      expect({
        plain: question.length,
        longest: Math.max(...texts.map((t) => t.length)) <= 3000,
        total: texts.reduce((sum, t) => sum + t.length, 0) <= 12_000,
        blocks: texts.length > 1,
        parted: texts.filter((t) => /&[a-z]{0,3}$/.test(t) || /^(amp|mp|p|lt|gt|t)?;/.test(t))
          .length,
      }).toEqual({ plain: 4000, longest: true, total: true, blocks: true, parted: 0 });
    },
    CHECK_TIMEOUT,
  );

  it(
    'check 3: 15,000 characters are cut with the sentence, both numbers plain characters of the text, Slack and the terminal the same question',
    async () => {
      const question = Array.from({ length: 150 }, (_, i) =>
        `Item ${String(i).padStart(3, '0')} & its terms: `.padEnd(99, 'x'),
      ).join('\n'); // 14,999 characters, one `&` in each line
      const w = await world(gateWorkflow('{{ run.params.question }}'));
      const driven = await agent(w, [
        '--workflow',
        'workflow.yaml',
        '--params',
        JSON.stringify({ question }),
      ]);
      const slack = textsOf(w.posts()[0]!.body.blocks!)
        .join('')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
      const terminal = terminalQuestion(driven.out());
      const [, shown, total] = CUT.exec(slack)!;
      const head = /^([\s\S]*?)…\[cut at mint: (\d+) of 14999 characters\]/.exec(slack)!;
      const preview = slack.slice(slack.indexOf('go ahead.]') + 'go ahead.]'.length).trim();
      // (1) red when nothing is cut, or either number is the escaped length (150 `&` count 600
      //     more); (2) prints the two numbers against what is on the screen.
      expect({
        total: Number(total),
        shown: Number(shown),
        kept: question.startsWith(head[1]!) && Number(head[2]) === head[1]!.length,
        room: head[1]!.length > 9000 && head[1]!.length < 10_000,
        same: terminal.startsWith(slack.slice(0, slack.indexOf('go ahead.]'))),
      }).toEqual({
        total: question.length + 'Reviewed.'.length,
        shown: head[1]!.length + (preview === 'Reviewed.' ? preview.length : 0),
        kept: true,
        room: true,
        same: true,
      });
    },
    CHECK_TIMEOUT,
  );

  it(
    'check 4: a question 0.50.0 opened and cut reads as 0.50.0 showed it',
    async () => {
      // The record and the text are a real run of the published 0.50.0 (the fixture says which).
      const old = JSON.parse(readFileSync(FIXTURE_050, 'utf8')) as {
        pending_gate: Record<string, unknown>;
        terminal_question: string;
      };
      const w = await world(FILE_WORKFLOW);
      writeFileSync(join(w.proj, 'report.txt'), 'short');
      register(w);
      const first = await agent(w, [
        '--workflow',
        'workflow.yaml',
        '--params',
        JSON.stringify({ path: join(w.proj, 'report.txt') }),
      ]);
      const runId = /Run ID: (\S+)/.exec(first.out())![1]!;
      const store = w.home.home.runStore;
      const { record } = await store.get(runId);
      await store.update({ ...record, pending_gate: old.pending_gate as never });
      const again = await agent(w, ['--run-id', runId]);
      // (1) red when the old question's preview is fitted in the new room (the file whole, or
      //     nearly, under a sentence saying 379 characters are shown); (2) prints both texts.
      expect(terminalQuestion(again.out()).split("\n\nThe step's whole output")[0]).toBe(
        old.terminal_question.replace(/^ {3}/gm, '').trimEnd(),
      );
    },
    CHECK_TIMEOUT,
  );

  it(
    'check 4: a new cut that states fewer than 600 shown (210 values of `&`, each cut) is not read as an old one: its preview stays',
    async () => {
      const w = await world(gateWorkflow('{{ run.params.v }}'.repeat(210)));
      const driven = await agent(w, [
        '--workflow',
        'workflow.yaml',
        '--params',
        JSON.stringify({ v: '&'.repeat(100) }),
      ]);
      const terminal = terminalQuestion(driven.out());
      // (1) red when "stored in at most 600 characters" is not asked: the preview is fitted in the
      //     old room, which this question overfills, so it is empty; (2) prints the numbers.
      expect({
        under600: Number(CUT.exec(terminal)![1]) < 600,
        long: terminal.length > 7000,
        preview: terminal.includes('go ahead.]\n\nReviewed.'),
      }).toEqual({ under600: true, long: true, preview: true });
    },
    CHECK_TIMEOUT,
  );

  it(
    'check 4: a new cut stored in a few hundred characters (a long output) is not read as an old one: its preview gets the new room',
    async () => {
      const w = await world(FILE_WORKFLOW);
      writeFileSync(join(w.proj, 'report.txt'), 'Line of the report. '.repeat(750));
      const driven = await agent(w, [
        '--workflow',
        'workflow.yaml',
        '--params',
        JSON.stringify({ path: join(w.proj, 'report.txt') }),
      ]);
      const terminal = terminalQuestion(driven.out());
      const preview = terminal.slice(terminal.indexOf('go ahead.]') + 'go ahead.]'.length);
      // (1) red when "fewer than 600 shown" is not asked: the preview is fitted in the old room, a
      //     few hundred characters; (2) prints the two numbers.
      expect({
        shown: Number(CUT.exec(terminal)![1]) > 9000,
        preview: preview.length > 9000,
      }).toEqual({ shown: true, preview: true });
    },
    CHECK_TIMEOUT,
  );
});
