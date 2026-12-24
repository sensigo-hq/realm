// docs-627.test.ts — #627 W, Part L: every sentence W adds to the docs, each held to what the build
// does (the #625 docs-claims pattern; guardrail 7(f)), and the CHANGELOG's lines under their headings.
// A claim is checked word for word; its behaviour is executed here, on the built packages.
//
// Every assertion carries (a) the change that turns it red and (b) what it prints on failure: the
// sentence, the tool names, the texts — never a token or an environment.
import { describe, it, expect, afterEach } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  advanceRun,
  answerArrivalOf,
  judgeFormWait,
  judgeGateAnswers,
  loadWorkflowFromString,
  submitHumanResponse,
  FORM_WAIT_SECONDS_DEFAULT,
} from '@sensigo/realm';
import { createRealmMcpServer, FORM_ASKS_AFTER_FIRST } from '@sensigo/realm-mcp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from '@modelcontextprotocol/sdk/client/stdio.js';
import { renderAnswerLine } from '../lib/holder-render.js';
import { gateAnswersStartLine, readBinDoorSettings } from '../lib/gate-answers-door.js';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const flat = (t: string) => t.replace(/\s+/g, ' ');
/** (a) red when the page no longer holds the sentence word for word; (b) prints the sentence. */
function claim(page: string, sentence: string): void {
  expect(
    flat(readFileSync(join(ROOT, page), 'utf8')),
    `${page} no longer says: ${sentence}`,
  ).toContain(flat(sentence));
}

const PAGE = 'docs/reference/mcp/gate-answers.md';

/**
 * Correction 2 (6.6 (d)): `realm serve --dev`'s output lines, read until its dev-mode warning, and the
 * index of the first listening line, the gate-answers line and the warning (-1 when absent). Prints
 * no environment: the child gets PATH and a fresh HOME only.
 */
async function serveOrder(
  cli: string,
): Promise<{ listening: number; value: number; warning: number }> {
  const port = await new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const free = typeof address === 'object' && address !== null ? address.port : 0;
      probe.close(() => resolve(free));
    });
  });
  // stdout and stderr on ONE pipe (`2>&1`), so the lines arrive in the order serve wrote them: its
  // warning goes to stderr, the other lines to stdout. `exec`: the signal below reaches serve itself.
  const child = spawn(
    '/bin/sh',
    [
      '-c',
      // The gate-answers default (2026-11-14): the warning prints under permitted only.
      `exec "$0" "$1" serve --dev --gate-answers permitted --port ${String(port)} --host 127.0.0.1 2>&1`,
      process.execPath,
      cli,
    ],
    {
      env: {
        PATH: process.env['PATH'] ?? '',
        HOME: mkdtempSync(join(tmpdir(), 'realm-docs-627-serve-')),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let out = '';
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('serve printed no dev-mode warning')),
        20_000,
      );
      child.stdout.on('data', (d: Buffer) => {
        out += d.toString();
        if (out.includes('Warning: dev mode')) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.on('close', () => reject(new Error('serve exited before its warning')));
    });
  } finally {
    child.kill('SIGTERM');
  }
  const lines = out.split('\n');
  const at = (p: (l: string) => boolean) => lines.findIndex(p);
  return {
    listening: at((l) => l.includes('listening on')),
    value: at((l) => l.startsWith('Gate answers over MCP:')),
    warning: at((l) => l.startsWith('Warning: dev mode')),
  };
}

const YAML = [
  'id: docs627',
  'name: docs627',
  'version: 1',
  'steps:',
  '  q:',
  '    description: Ask.',
  '    execution: auto',
  '    trust: human_confirmed',
  '    gate:',
  '      choices: [approve, reject]',
  '  after:',
  '    description: After.',
  '    execution: agent',
  '    depends_on: [q]',
].join('\n');

/** Every handle a cell opened, cleaned after it. */
const homes: TempHome[] = [];
afterEach(async () => {
  for (const t of homes.splice(0)) await t.cleanup();
});

async function session(gateAnswers?: 'asked' | 'permitted' | 'withheld', forms = false) {
  const h = await makeTempHome();
  homes.push(h);
  const runStore = h.home.runStore;
  const workflowStore = h.home.workflowStore;
  const def = loadWorkflowFromString(YAML);
  await workflowStore.register(def);
  const server = createRealmMcpServer({
    runStore,
    traceBufferStore: h.home.traceBufferStore,
    failedAttemptStore: h.home.failedAttemptStore,
    workflowStore,
    ...(gateAnswers !== undefined ? { gateAnswers } : {}),
  });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: 'docs-627', version: '0' },
    forms ? { capabilities: { elicitation: { form: {} } } } : {},
  );
  await Promise.all([server.connect(st), client.connect(ct)]);
  await new Promise((r) => setTimeout(r, 20));
  const tools = async () => (await client.listTools()).tools;
  return { runStore, def, client, tools };
}

describe('#627 W — gate-answers.md, sentence by sentence', () => {
  it('the three values: what the agent gets, by tool name', async () => {
    claim(
      PAGE,
      // The gate-answers default (2026-11-14): `offered` is `permitted`, its old name still read.
      '| `permitted` | The answer tool, for any client of the server, the agent included. `offered`, its name until version 0.49.0, still works. |',
    );
    claim(
      PAGE,
      // #819 correction 1 (02 W4): a gate has no agent_hint key — the gated step's instructions are
      // sent as the reply's gate.agent_hint (door-627 :: "cell 27b — a reply’s gate.agent_hint is
      // labelled …").
      "| `withheld` | No tool on the server records an answer, and its replies name no way to answer, except where a workflow's own text does: a gated step's `instructions` (sent as the reply's `gate.agent_hint`) and `protocol.rules` are forwarded labelled as the author's, and warned about when the workflow is loaded; other step text and `quick_start` are forwarded as written. |",
    );
    // Correction 2 (6.4), the labelled half: executed by door-627 :: "cell 27b — author text is
    // labelled, under every value" (the instructions and the rules), :: "cell 27b — a reply’s
    // gate.agent_hint is labelled …" (the agent_hint) and w-627 :: "W-l1: a load note for author text
    // that names an answer tool" (the warning).
    claim(
      PAGE,
      "a gated step's `instructions` (sent as the reply's `gate.agent_hint`) and `protocol.rules` are forwarded labelled as the author's, and warned about when the workflow is loaded",
    );
    // The as-written half: executed below, "correction 2 (6.4): other step text and quick_start are
    // forwarded as written", and by door-627's first cell 27b (an ordinary step's instructions).
    claim(PAGE, 'other step text and `quick_start` are forwarded as written.');
    claim(
      PAGE,
      // The gate-answers default (2026-11-14): the row's HTTP half is executed by http-door-627 ::
      // "a server built per request …" and realm-mcp's gate-answers-default.test.ts AC2.
      "| `asked` | The default. No agent gets a tool that records an answer, in any app. In an app that shows forms, the question goes to the person in the app's own form. In an app without forms, and on an HTTP server built per request (`realm serve`, or a program that builds a server per request or passes `statelessHttp`), no form is sent: a person answers in a terminal on the server's machine, as the user that runs the server, with `realm run respond`. Changed after version 0.49.0: before, the agent kept the answer tool in an app without forms. |",
    );
    const has = async (g: 'asked' | 'permitted' | 'withheld' | undefined, forms: boolean) =>
      (await (await session(g, forms)).tools()).some((t) => t.name === 'submit_human_response');
    // (a) red when a value lists the answer tool against the page (the fallback row kept: asked
    //     without forms); (b) prints each.
    expect([
      await has(undefined, true),
      await has(undefined, false),
      await has('permitted', true),
      await has('withheld', false),
    ]).toEqual([false, false, true, false]);
  });

  it('three ways to set it; the most restrictive wins; a bad value stops the server', () => {
    claim(
      PAGE,
      'There are three ways to set the value: the `--gate-answers` flag of `realm mcp` and `realm serve`, the `REALM_MCP_GATE_ANSWERS` environment variable, and the `gateAnswers` option of `createRealmMcpServer`. When more than one is set, the most restrictive value wins: `withheld`, then `asked`, then `permitted`. A value that is not one of the three, and not `offered`, stops the server from starting.',
    );
    const r = judgeGateAnswers({ flag: 'permitted', env: 'asked', option: 'withheld' });
    // (a) red when a less restrictive value wins, or a bad value starts; (b) prints the reading.
    expect({
      won: r.ok ? r.setting.value : 'bad',
      bad: readBinDoorSettings('mcp', { gateAnswers: 'nope' }, {}).ok,
    }).toEqual({ won: 'withheld', bad: false });
  });

  it('a variable exported in a shell may not reach a server the client starts (the SDK’s stdio spawn passes a reduced environment)', () => {
    // Correction 1 (F6): "may not" — only the TypeScript SDK's client is executed here; other
    // clients build their own environment.
    claim(
      PAGE,
      'Set the value in your MCP client\'s own config, as an argument (`"args": ["mcp", "--gate-answers", "withheld"]`) or in its `env` block. A variable you export in a shell may not reach a server your client starts (the MCP SDK\'s client starts servers with a reduced environment).',
    );
    process.env['REALM_MCP_GATE_ANSWERS'] = 'withheld';
    const passed = getDefaultEnvironment();
    delete process.env['REALM_MCP_GATE_ANSWERS'];
    // (a) red when the SDK's spawn starts passing the shell's variables; (b) prints whether it did.
    expect('REALM_MCP_GATE_ANSWERS' in passed).toBe(false);
  });

  it('the start lines name the value, and under withheld and asked the person’s route', () => {
    claim(
      PAGE,
      '`realm mcp` and `realm serve` print the value they run with when they start. Under `withheld`, and under `asked`, they also print how a person answers from a terminal: `realm run inspect <run_id>`, then `realm run respond <run_id> --gate <gate_id> --choice <choice>`.',
    );
    const route = (input: Parameters<typeof judgeGateAnswers>[0], http: boolean) => {
      const r = judgeGateAnswers(input);
      const line = r.ok ? gateAnswersStartLine(r.setting, http) : '';
      return (
        line.includes('realm run inspect <run_id>') &&
        line.includes('realm run respond <run_id> --gate <gate_id> --choice <choice>')
      );
    };
    // (a) red when a start line drops the route (PR #1167 correction 1, item 9: asked's too, on
    //     both doors); (b) prints each.
    expect({
      withheld: route({ flag: 'withheld' }, false),
      askedMcp: route({}, false),
      askedServe: route({}, true),
    }).toEqual({ withheld: true, askedMcp: true, askedServe: true });
  });

  it('another server or CLI on the same store can still record answers', async () => {
    claim(
      PAGE,
      'Another Realm server or CLI that uses the same store can still record answers. The value holds only for the server it is given to.',
    );
    const s = await session('withheld');
    const { record: run } = await s.runStore.create({
      workflowId: s.def.id,
      workflowVersion: 1,
      params: {},
    });
    await advanceRun(s.runStore, s.def, { runId: run.id });
    const gateId = (await s.runStore.get(run.id)).record.pending_gate!.gate_id;
    const reply = await submitHumanResponse(s.runStore, s.def, {
      runId: run.id,
      gateId,
      choice: 'approve',
      route: 'cli',
    });
    // (a) red when a withheld server's value reaches the store (the CLI refused); (b) prints the status.
    expect(reply.status).toBe('ok');
  });

  it('the form: sent on the first reach; one field; only an accepted choice records; the wait and its bounds; present_question’s cap', () => {
    claim(
      PAGE,
      'Under `asked`, in an app that shows forms, the question is sent to the user\'s app as a form the first time `start_run`, `execute_step` or `advance_run` reaches it. The form has one field, "Your answer", whose options are the question\'s choices. Only an accepted form holding one of those choices records an answer. A declined, cancelled or failed form records nothing, and the question keeps waiting.',
    );
    claim(
      PAGE,
      // Correction 2 (6.9): "when the gate declares `on_expiry`" — executed by form-627 :: "1.1 (a)"
      // and "1.1 (b)"; the refusal wherever no form is sent — executed here (the bins and the
      // library) and by gate-answers-door-627's 4.2 rows and door-627's 4.2 library cell.
      "Realm waits for the form itself. The wait ends at the question's deadline when the gate declares `on_expiry`, or at the end of the call's own time: 240 seconds by default, counted from the start of the call. `--form-wait-seconds` (`REALM_MCP_FORM_WAIT_SECONDS`, the `formWaitSeconds` option) changes it, from 30 to 3600 seconds; when it is set in more than one place, the smallest value wins. The setting is refused at start wherever no form is sent: under `withheld` or `permitted`, on `realm serve`, and with `statelessHttp`.",
    );
    // Executed by form-627 :: "1.1 (a): a finding-only gate past its deadline still gets a form" and
    // :: "1.1 (b): … waits the form wait".
    claim(
      'docs/reference/workflow/gates.md',
      "Under `asked`, such a question can still be sent as a form after its deadline; the form waits the server's form wait.",
    );
    claim(
      PAGE,
      "The tool `present_question` sends the form again. It is listed only in a session whose client shows forms, and it can send one question's form three more times in one server process.",
    );
    const w = judgeFormWait({ flag: '600', env: '120' });
    // (a) red when the default, the bounds, the smallest-wins rule, serve's refusal or the cap move;
    //     (b) prints each fact. (The form's field, its non-answers and the first send are executed in
    //     form-627.test.ts, cell 21.)
    expect({
      dflt: FORM_WAIT_SECONDS_DEFAULT,
      smallest: w.ok ? w.setting.seconds : 'bad',
      low: judgeFormWait({ flag: '29' }).ok,
      high: judgeFormWait({ flag: '3601' }).ok,
      serve: readBinDoorSettings('serve', { formWaitSeconds: '60' }, {}).ok,
      withheld: readBinDoorSettings('mcp', { gateAnswers: 'withheld', formWaitSeconds: '60' }, {})
        .ok,
      permitted: readBinDoorSettings('mcp', { gateAnswers: 'permitted', formWaitSeconds: '60' }, {})
        .ok,
      stateless: (() => {
        try {
          // #616 PR-2a (ii-b): no store, on purpose (a refusal that comes first); cast past the four required.
          createRealmMcpServer({ statelessHttp: true, formWaitSeconds: 60 } as never);
          return true;
        } catch {
          return false;
        }
      })(),
      cap: FORM_ASKS_AFTER_FIRST,
    }).toEqual({
      dflt: 240,
      smallest: 120,
      low: false,
      high: false,
      serve: false,
      withheld: false,
      permitted: false,
      stateless: false,
      cap: 3,
    });
  });

  it('the await entry, and letting an agent answer in an app without forms: sentences pinned by door-627.test.ts’s and gate-answers-default.test.ts’s executed cells', () => {
    claim(
      PAGE,
      "The agent never gets an answer call for such a question. Its reply's `next_actions` entry has `awaiting` instead of `instruction`: the question's run, gate, step and choices, with words that say whether a form was sent in this session.",
    );
    // The gate-answers default (2026-11-14): the paragraph that named the fallback's mark (and its
    // dated Claude Code observation) is replaced. Executed by realm-mcp's gate-answers-default.test.ts
    // :: "offered given as %s" (the agent's answer recorded under permitted) and door-627 :: "row by
    // row, by tool NAME" (permitted lists the answer tool whatever the client's forms).
    claim(
      PAGE,
      'To let an agent answer in an app without forms, set `permitted`: the agent then records answers itself, and Realm cannot see whether a person agreed. A headless client that declares forms but cancels them leaves the question waiting: set `permitted` for such a client.',
    );
  });

  it('what an answer records, and the inspect line the page shows', () => {
    // #819 (item 28): `slack` — executed by slack-gate-notifier :: "exact match resolves gate and
    // posts confirmation reply" (the answer's entry records route slack).
    claim(
      PAGE,
      "| `answer` | `{ route, shown? }`: `mcp_form`, `mcp`, `cli` or `slack`, as its door declared it; `{ absent: 'route_not_declared' }` from a program that declared none. |",
    );
    // Correction 1 (F6): ":42" is executed by answer-record-627 :: "`realm run respond` records route
    // cli …" (the entry's driven_by is the program that recorded it: respond, running as ops).
    claim(PAGE, '| `driven_by` | The program that recorded it. |');
    claim(
      PAGE,
      '| `client_prompt_requested` | `true` when the app was asked to have the person approve the call. |',
    );
    claim(
      PAGE,
      "| `principal` | Who the server's transport authenticated: an API key's id, `realm serve`'s shared token (which names no one), or why there is none. |",
    );
    claim(PAGE, 'An entry written by an earlier version reads `how it arrived was not recorded`.');
    const page = readFileSync(join(ROOT, PAGE), 'utf8');
    const example = page.split('\n').find((l) => l.startsWith('Answer: approve'));
    const line = renderAnswerLine(
      {
        choice: 'approve',
        answered_by: { by: null, absent_cause: 'not_stated' },
        // #729 PR-6a (B8): the page's example time.
        at: '2026-11-12T10:02:14.131Z',
        claim_proof: { proof: 'absent' },
      },
      answerArrivalOf({
        answer: { route: 'mcp_form', shown: { renderer: 'realm-mcp-form/1' } },
        driven_by: { by: 'ops@server-1', by_source: 'derived', channel: 'mcp-stdio' },
      }),
    );
    // (a) red when the page's example is not what inspect prints for those facts; (b) prints both.
    expect({
      example,
      earlier: renderAnswerLine(
        { choice: 'x', answered_by: { by: null, absent_cause: 'not_stated' } },
        answerArrivalOf({}),
      ).includes('how it arrived was not recorded'),
    }).toEqual({
      example: line,
      earlier: true,
    });
  });

  it('the separation check: sentences pinned by separation-check-627.test.ts', () => {
    // #790: the two paragraphs on condition 2's "not probed" reading are gone; the sentences that
    // replace them are pinned by separation/separation-790.test.ts :: "the docs".
    // Correction 2 (6.3); #790: "start no server" — the only programs it runs are named below,
    // executed by separation-790 :: "S2" (one spawn site) and the spy after every cell (getent and
    // dscl among its shapes; #790 correction, W §1).
    // #819 (08, B F10): "the version, list and check modes" — the spy's shapes (`sudo -V` among
    // them) and separation-790 :: "S2"; (C3) "a store this login owns is within its reach" —
    // separation-check-627 :: "C3: a store this login owns, locked (mode 000), …".
    // #819 Unit B re-pin (was "one that is not found is not measured"; the correction: "(Realm's
    // store was not found)", "the separation check's first line"): "reads unknown (…), so the
    // separation check's first line reads "Separation: unknown"" — separation-check-627 :: "correction 1 (D1):
    // the mode is never guessed …" (the missing store) and "#819 Unit B: the words" :: "1. …".
    // #819 Unit A re-pin (A8): the programs gain `id -G` — separation-790 :: the spy's shapes and
    // "S3: the runner refuses …" (its id row), and "#819 Unit A" :: "A3: …" (each its id answer).
    // #616 PR-2a (i): "With an empty HOME the check prints its value line and then stops with the home
    // refusal" — home-path-616 :: "realm mcp --check and realm serve --check: the value line, then the
    // Error line, exit 1".
    claim(
      PAGE,
      "`realm mcp --check` and `realm serve --check` print the value the server would start with and where it came from, then a separation check, and start no server; the only programs the check runs are the version, list and check modes of sudo, doas and polkit named below, `getent`, which looks users and groups up, and `id -G`, which lists a user's groups (on macOS, `dscl . -read /Users/<user> UserShell`, for a user's shell). Run it from the agent's own shell: it measures what that login can reach. With `HOME` set to the home of the user that runs Realm, it checks that user's store: a store of another user's that this login cannot open is measured out of its reach, a store this login owns is within its reach, and one that is not found reads unknown (Realm's store was not found), so the separation check's first line reads \"Separation: unknown\". With an empty HOME the check prints its value line and then stops with the home refusal. The agent's own app settings are read from the login's own home, never from `HOME`.",
    );
    // Correction 1 (F6): ":56" is executed by separation-check-627 :: "correction 1 (D1): the mode is
    // never guessed" (the denied and the missing store) and :: "each condition line in its states"
    // (the agent's settings read from /home/agent while HOME holds the opposite).
    // #790 (01b #3): condition 3's words — executed by separation-790 :: "the LXD socket accepts",
    // :: "the login is in the group …" and :: "01b #3: condition 3's words".
    claim(
      PAGE,
      'The check says an agent cannot record a gate answer only when all of these hold: the store belongs to another user; this login cannot write or read the store, become that user without a password, reach an engine that runs containers or machines as root (Docker, LXD, Incus, Podman, libvirt or containerd), or be in a group that reaches one or the disks, or change the files Realm executes; and `--gate-answers withheld` is given on the `--check` line itself.',
    );
    // Correction 1 (F6): ":58" is executed by separation-check-627 :: "each prevents conjunct alone
    // takes the claim away" (every conjunct but reading) and :: "correction 1 (F6): gate-answers.md
    // :58 — a store this login can only read …" (reading the store). Correction 2 (8.5): the
    // informational lines' label — :: "the whole output: … (the information lines marked "(fact)")".
    // #819 (C4): the economics line's three branches — separation-check-627 :: "C4: the economics
    // line — named (measured), not named in a realm.yaml read (fact), no realm.yaml read (unknown)".
    // #819 follow-up 2 (walk --check wording): separation-check-627 :: "\"not measured\" where nothing was read now …", :: "the economics line answers its own question …", :: "a --project folder that is not there …" and the re-pinned "the whole output …", "C4: the economics line …".
    claim(
      PAGE,
      "Each condition prints as measured, as configured but not enforced by Realm, as unknown with its cause, or as not measured when the check reads nothing for it: whether another Realm server or CLI uses the store, the service user when none is named, and the economics line when no `realm.yaml` is given. The store's time basis prints as a fact, marked (fact). When the `realm.yaml` the check read names no `runner.cache.economics`, the economics line says whether this login can change that `realm.yaml`. A `--project` folder that is not there reads unknown (no such folder), and a folder with no `realm.yaml` is named.",
    );
    // #819 Unit B: separation-check-627 :: "#819 Unit B: the words" — "1. the header, each mode …"
    // (the first line's word), "2. the summary, each gap × basis …" (its two words) and "4. the cross
    // cell …" (the condition lines' words, the same evidence).
    claim(
      PAGE,
      'The separation check\'s first line uses the condition lines\' words: it reads "Separation: unknown" when the check cannot tell which separation holds, and its summary says a condition "is unknown" when the check read it and could not settle it, and "was not measured" only when the check read nothing for it.',
    );
    // #819 correction 1 (walk --check wording 2, 3): separation-check-627 :: "each condition line in
    // its states …" (condition 7: "read from two files", each named under /home/agent while HOME
    // holds the opposite).
    claim(
      PAGE,
      "The agent's sandbox line is read from two settings files in the login's own home, and says so.",
    );
    // Correction 2 (6.2): executed by :: "the positive cell: …, with its proviso" (the first three
    // provisos) and :: "correction 1 (D1): the mode is never guessed …" (the `denied` store: the
    // extension-file proviso, on its no-elevation fixture).
    claim(
      PAGE,
      "The claim then names what the check cannot read: that no program Realm runs can run code for the agent, that Realm's server runs the Node binary and Realm package the check ran from, that every Realm server on the machine starts with `--gate-answers withheld`, and, when the store could not be opened read-only, that no registered workflow's extension file can be changed by this login.",
    );
  });
});

describe('#627 W — the other pages W changed', () => {
  it('tools.md (correction 1, C4): poll_after_ms rides an await entry, the opening confirm_required reply included', async () => {
    claim(
      'docs/reference/mcp/tools.md',
      'Whenever the reply carries an await entry — with `agent_action: "await"`, and on a `confirm_required` reply whose question this session cannot answer',
    );
    const s = await session('withheld');
    const opened = JSON.parse(
      (
        (await s.client.callTool({
          name: 'start_run',
          arguments: { workflow_id: s.def.id, params: {} },
        })) as { content: Array<{ text: string }> }
      ).content[0]!.text,
    ) as Record<string, unknown>;
    // (a) red when the opening reply under withheld carries no pace, or is not confirm_required;
    //     (b) prints the status and the pace's presence.
    expect({ status: opened['status'], paced: typeof opened['poll_after_ms'] }).toEqual({
      status: 'confirm_required',
      paced: 'number',
    });
  });

  it('gates-and-trust.md, connect-an-mcp-client.md, human-gates.md, what-is-realm.md: who can answer follows the value', async () => {
    claim(
      'docs/concepts/gates-and-trust.md',
      '`--gate-answers permitted` gives the answer tool to every client, the agent included. `offered`, its name until version 0.49.0, still works. Under `withheld` no tool on the server records an answer.',
    );
    claim(
      'docs/concepts/gates-and-trust.md',
      'start the MCP server with `--gate-answers withheld` and answer from the command line',
    );
    claim(
      'docs/guides/connect-an-mcp-client.md',
      "- By default, no agent gets a tool that records a gate answer through Realm's MCP server: in an app that shows forms the person answers in the app's form; elsewhere a person answers in a terminal on the server's machine with `realm run respond`.",
    );
    claim(
      'docs/guides/human-gates.md',
      'That refusal is from a server started with `--gate-answers permitted`, whose sessions list the answer tool. Under the default `asked`, and under `withheld`, the refusal names no answer, and `next_actions` holds the await entry instead of the answer call',
    );
    claim(
      'docs/start/what-is-realm.md',
      'That is a session of a server started with `--gate-answers permitted`, whose assistant has the answer tool. Under the default `asked`, and under `withheld`, the refusal names no answer',
    );
    /** A step waiting on the open question, called by name: the refusal's answer words and entry. */
    const refusalAt = async (g: 'asked' | 'permitted' | 'withheld', forms: boolean) => {
      const s = await session(g, forms);
      const text = async (name: string, args: Record<string, unknown>) =>
        JSON.parse(
          (
            (await s.client.callTool({ name, arguments: args })) as {
              content: Array<{ text: string }>;
            }
          ).content[0]!.text,
        ) as Record<string, unknown>;
      const started = await text('start_run', { workflow_id: s.def.id, params: {} });
      const r = await text('execute_step', {
        run_id: started['run_id'],
        command: 'after',
        params: {},
      });
      const first = (r['next_actions'] as Array<{ instruction: unknown; awaiting?: unknown }>)[0];
      return {
        tools: (await s.tools())
          .map((t) => t.name)
          .filter((n) => n === 'submit_human_response' || n === 'present_question'),
        namesAnswer: String(r['context_hint']).includes('submit_human_response'),
        firstEntry: first?.awaiting !== undefined ? 'await' : 'call',
      };
    };
    // (a) red when a session lists an answer tool against these pages, or a refusal names the
    //     answer where no tool records one; (b) prints each session's tools and refusal.
    expect({
      withheld: await refusalAt('withheld', false),
      forms: await refusalAt('asked', true),
      askedNoForms: await refusalAt('asked', false),
      permitted: await refusalAt('permitted', false),
    }).toEqual({
      withheld: { tools: [], namesAnswer: false, firstEntry: 'await' },
      forms: { tools: ['present_question'], namesAnswer: false, firstEntry: 'await' },
      // The gate-answers default (2026-11-14): asked without forms reads as withheld does.
      askedNoForms: { tools: [], namesAnswer: false, firstEntry: 'await' },
      permitted: { tools: ['submit_human_response'], namesAnswer: true, firstEntry: 'call' },
    });
  });

  it('tools.md: the gate example is a permitted session’s; error_details names the new typed facts', () => {
    // The gate-answers default (2026-11-14): executed by realm-mcp's docs-claims-625 :: "tools.md's
    // \"A step with a gate\" example" (its server started with permitted) and gate-answers-default ::
    // "AC1 — …" (the default's reply has the await entry, as withheld's does).
    claim(
      'docs/reference/mcp/tools.md',
      'This reply came from a server started with `--gate-answers permitted`. Under the default `asked`, and under `withheld`, the agent gets no answer call: the entry has `awaiting` instead of `instruction`.',
    );
    claim(
      'docs/reference/mcp/tools.md',
      'a registered workflow a later version of Realm wrote: `STATE_NEWER_FORMAT`, added after version 0.47.0',
    );
  });

  it('run-state-and-health.md and the MCP README: the read’s session; one answer tool per session (the README’s list is checked against the server by docs-sweep-625)', () => {
    claim(
      'docs/reference/mcp/run-state-and-health.md',
      'This read came from a server started with `--gate-answers permitted`. Under the default `asked`, and under `withheld`, the entry has `awaiting` in place of `instruction`,',
    );
    claim(
      'packages/mcp-server/README.md',
      "under `asked` in a session whose client shows forms, `present_question` takes its place and sends the waiting question to the user's app as a form",
    );
  });

  it('top-level-fields.md: rule 2’s variants by value', () => {
    claim(
      'docs/reference/workflow/top-level-fields.md',
      // #819 correction 1 (02 W1): realm-mcp door-627 :: the protocol rules' row (":481") and
      // "#819 correction 1 (02 W1): a reply whose gate carries no display …".
      // The gate-answers default (2026-11-14): the page's six rules are the default's, which are
      // withheld's (realm-mcp docs-pages-625-guides :: "… the six standard rules"); permitted's rule 2
      // is door-627 :: "rule 2, the await rule …".
      'The second rule above is the one a session gets from a server whose gate-answers value is `asked`, the default, when its client shows no forms, and under `withheld`. Under `permitted` it reads: "When you receive status \'confirm_required\', read gate.agent_hint for instructions when the reply has one, present gate.display to the user verbatim when the reply has one, wait for their response, then call submit_human_response by copying the call in next_actions[0].instruction.call_with and filling in their choice."',
    );
    claim(
      'docs/reference/workflow/top-level-fields.md',
      "Under `asked` with a client that shows forms, it reads: \"When you receive status 'confirm_required', read gate.agent_hint when the reply has one; the user's app shows them the question as a form; follow next_actions.\"",
    );
    claim(
      'docs/reference/workflow/top-level-fields.md',
      "A reply has `gate.agent_hint` only when the gate's step has `instructions`.",
    );
  });

  it('error-codes.md and run-record-and-export.md: the new code and the three evidence rows', () => {
    claim(
      'docs/reference/error-codes.md',
      'A registered workflow was written by a later version of Realm, in a definition format above the one this version reads, so this version refuses it instead of ignoring requirements it cannot read.',
    );
    claim(
      'docs/reference/run-record-and-export.md',
      '| `client_prompt_requested` | boolean | No | On a gate answer: `true` when the door asked the client to have the person approve the call. Added after version 0.47.0. |',
    );
  });

  it('realm-mcp-and-serve.md and connect-an-mcp-client.md: the flags, the start line, the tool list', () => {
    claim(
      'docs/reference/cli/realm-mcp-and-serve.md',
      'When it starts, `realm mcp` prints one line to standard error: the gate-answers value it runs with, where it came from, and what that means (added after version 0.47.0, which printed nothing).',
    );
    // The release pass after 0.48.0 (P4, 2026-11-11): `realm --help` lists seven commands; `db` is this release's.
    claim(
      'docs/reference/cli/realm-mcp-and-serve.md',
      '`realm` has seven commands: `workflow`, `run`, `db`, `agent`, `listen`, `mcp` and `serve`.',
    );
    // Correction 2 (6.9, 4.2): executed by gate-answers-door-627's 4.2 rows (serve, and mcp under
    // withheld and permitted) and this file's form-wait cell.
    claim(
      'docs/reference/cli/realm-mcp-and-serve.md',
      '`realm serve` sends no forms, so `--form-wait-seconds`, or `REALM_MCP_FORM_WAIT_SECONDS`, stops it from starting, as it stops `realm mcp` under `withheld` or `permitted`: the setting is refused at start wherever no form is sent. Added after version 0.47.0.',
    );
    claim(
      'docs/reference/cli/realm-mcp-and-serve.md',
      'Refused at start under `withheld` or `permitted`, which send no form. Added after version 0.47.0.',
    );
    // Correction 2 (6.9, 4.1, 4.5): executed by door-627 :: "(A4) — `realm-mcp --gate-answers
    // withheld` refuses the start" and its 4.1 cells (the variables judged; the start line on stderr).
    // Gap 2 (iv-b1): `REALM_MCP_FAILURE_TEXT` by mcp-server failure-text-iv-b1's realm-mcp bin cells.
    // #616 PR-2a (ii-a): "It opens `~/.realm` itself, the same home every `realm` command uses." —
    // executed by holder-625-journeys.test.ts (the program on a scratch HOME; the run read from
    // that HOME's `.realm/runs`) and docs-pages-625-guides.test.ts (a workflow `realm workflow
    // register` put under HOME, started through the program); the new sentence sits inside this
    // run of the paragraph, so the one claim pins its place too.
    claim(
      'docs/reference/cli/realm-mcp-and-serve.md',
      'The package `@sensigo/realm-mcp` installs a command `realm-mcp`, which starts the same server. It opens `~/.realm` itself, the same home every `realm` command uses. It takes no flags and refuses any; it reads `REALM_MCP_GATE_ANSWERS`, `REALM_MCP_FORM_WAIT_SECONDS` and `REALM_MCP_FAILURE_TEXT` (the last added after version 0.50.0), and prints its start line on stderr, and the same two lines as `realm mcp` for an app that shows no forms (its remedy naming `REALM_MCP_GATE_ANSWERS`) and for `offered`.',
    );
    // #616 PR-2a (ii-a): the CHANGELOG's line — "its own file" executed by docs-examples-625's cell
    // (the package's `bin` is the entry the CLI's tests resolve) and every spawn through
    // `resolveMcpServerEntry()`; "opens `~/.realm` itself" by the two journey cells named above.
    // #616 PR-2c c12 (LEFTOVERS-2c 56): the refusal is the store's line, as `realm-mcp` prints it
    // (mcp-server foreign-test-clock-715.test.ts: `realm-mcp: This Realm keeps its store …`), never
    // the code, which the line does not carry.
    claim(
      'CHANGELOG.md',
      "**The `realm-mcp` command runs from its own file and opens `~/.realm` itself. It now keeps its store in `realm.db` there, as every `realm` command does; it needs Node 22.22.3 or a later 22.x release, or Node 24.15.0 or later, to start, and a home that still holds the old JSON folders is refused with the store's legacy-store line (`realm-mcp: This Realm keeps its store in realm.db …`) until they are moved aside (issue #616).**",
    );
    // #616 PR-2c c10b-3a: home-server.test.ts (mcp-server): the entry, what it returns, and that
    // `index.ts` reaches neither it nor the store package; foreign-test-clock-715's bin cells.
    claim(
      'CHANGELOG.md',
      "`@sensigo/realm-mcp/home` exports `createRealmMcpServerOnHome({ home?, … })`: it opens the Realm home's SQLite store once for the process and serves the MCP tools over it, returning `{ server, close }`; the `realm-mcp` command uses it. `createRealmMcpServer` with four injected stores is unchanged and loads no SQLite.",
    );
    // #616 PR-2c c10b-2: foreign-test-clock-715.test.ts (mcp-server): the bin's refusals and its start line.
    claim(
      'CHANGELOG.md',
      '`realm-mcp` prints its start line only after its store opened; a store that cannot be opened is one line, `realm-mcp: <reason>`, and exit 1, never a stack trace.',
    );
    // Correction 2 (6.1): executed by http-door-627 :: "a server built per request — realm serve’s
    // shape …" (no form, the answer tool stays) and door-627's tool list per session.
    claim(
      'docs/reference/cli/realm-mcp-and-serve.md',
      '`present_question` under `asked` with a forms client of `realm mcp` (never on `realm serve`, which sends no forms), and neither under `withheld`, or under `asked` with a client that shows no forms, which serve 11.',
    );
    claim(
      'docs/guides/connect-an-mcp-client.md',
      // Correction 2 (6.5): "may not reach", with the reason — as gate-answers.md :17 (correction 1, F6).
      "Set it here, or in the entry's `env` block as `REALM_MCP_GATE_ANSWERS`: a variable you export in a shell may not reach a server the assistant starts (the MCP SDK's client starts servers with a reduced environment).",
    );
  });

  it('realm-run-reading.md and human-gates.md: the question line and the respond line (cell 13 executes them)', () => {
    claim(
      'docs/reference/cli/realm-run-reading.md',
      "The `Question:` line is the gate's message as it read when the gate opened — never the workflow's current text.",
    );
    // Correction 2 (6.7): each executed by answer-record-627 — the prompt line by "correction 2
    // (2.2)"'s prompt cell, and each absence by its own cell (none, not recorded, E6, 8.3, 2.1).
    const READ = 'docs/reference/cli/realm-run-reading.md';
    claim(
      READ,
      'For a gate with no message, it is the step\'s prompt, read from the workflow as registered now and rendered with what the step had when the gate opened, and the line says so: `Question (the step\'s prompt, from the workflow as registered now): "…"`.',
    );
    for (const absence of [
      '`Question: none — the gate declares no message and its step no prompt`',
      '`Question: not recorded — this gate was opened by a version of Realm that did not keep its message`',
      "`Question: not shown — the workflow's definition cannot be read`",
      "`Question: not shown — the gate's step is not in the workflow's definition`",
      "`Question: not shown — the step's prompt could not be rendered`",
    ]) {
      claim(READ, `- ${absence}`);
    }
    claim(
      'docs/guides/human-gates.md',
      "`realm run inspect <run-id>` shows the gate's ID, its question as the person reads it, its choices and the command that answers it",
    );
  });
});

describe('#627 W correction 1 — the claims F asks for', () => {
  const F1 =
    'On an HTTP server built per request — `realm serve`, or a program that builds a server per request or passes `statelessHttp` — no client gets forms: under `asked` every client keeps the answer tool, marked for approval. A program that keeps one server per HTTP session sends forms as stdio does.';
  // The gate-answers default (2026-11-14): the pages' sentence since then (the CHANGELOG keeps F1 in
  // its 0.48.0 entry).
  const F1_NOW =
    'On an HTTP server built per request — `realm serve`, or a program that builds a server per request or passes `statelessHttp` — no client gets forms. A program that keeps one server per HTTP session sends forms as stdio does.';

  it('F1: the HTTP doors, on the four pages (executed by realm-mcp’s http-door-627.test.ts over real HTTP)', () => {
    // (a) red when a page drops or rewords the sentence; (b) prints it. Its behaviour: http-door-627
    // :: "a server built per request …" and :: "a server kept per HTTP session …". The CHANGELOG's
    // 0.48.0 entry keeps F1; the pages say F1_NOW (the gate-answers default, 2026-11-14), and
    // gate-answers.md's asked row the per-request half.
    claim('CHANGELOG.md', F1);
    for (const page of ['docs/concepts/gates-and-trust.md', 'docs/guides/human-gates.md']) {
      claim(page, F1_NOW);
    }
    claim(
      PAGE,
      'In an app without forms, and on an HTTP server built per request (`realm serve`, or a program that builds a server per request or passes `statelessHttp`), no form is sent',
    );
    // The README's options row: `statelessHttp` by http-door-627, `principal` by principal-627 (cell
    // 25 through the real doors), the two values by w-627's judged-once cells.
    claim(
      'packages/mcp-server/README.md',
      // Correction 2 (6.9, 1.7): the JSON-reply transport — http-door-627 :: "a server kept per HTTP
      // session with enableJsonResponse: no form reaches the client …".
      '`gateAnswers?` (`asked`, `permitted` or `withheld`; `offered`, its name until version 0.49.0, still works), `onSessionWithoutForms?` (called once when a session whose client shows no forms starts under `asked`; the library prints nothing), `formWaitSeconds?`, `principal?` (what the transport authenticated, stamped on every answer), `statelessHttp?` (pass `true` when a server is built per HTTP request, or a per-session transport with `enableJsonResponse`: no form can be held open)',
    );
  });

  it('F4: tools.md :46 and :105 — advance_run at a question under withheld: ok, agent_action await, the await entry; with the answer tool, the answer', async () => {
    claim(
      'docs/reference/mcp/tools.md',
      'as `await` (a held step that can still finish, or a question handed to the person)',
    );
    claim(
      'docs/reference/mcp/tools.md',
      'Follow `next_actions`; an open question is named there by its answer where this session has the answer tool; else by the await entry.',
    );
    const stateAt = async (g: 'withheld' | 'permitted') => {
      const s = await session(g);
      const call = async (name: string, args: Record<string, unknown>) =>
        JSON.parse(
          (
            (await s.client.callTool({ name, arguments: args })) as {
              content: Array<{ text: string }>;
            }
          ).content[0]!.text,
        ) as Record<string, unknown>;
      const started = await call('start_run', { workflow_id: s.def.id, params: {} });
      const state = await call('advance_run', { run_id: started['run_id'] });
      const first = (
        state['next_actions'] as Array<{ awaiting?: unknown; instruction?: { tool?: unknown } }>
      )[0];
      return {
        status: state['status'],
        action: state['agent_action'],
        first: first?.awaiting !== undefined ? 'await' : first?.instruction?.tool,
      };
    };
    // (a) red when a question handed to the person does not read as await, or the answer tool's
    //     session is not named the answer; (b) prints each reply's status, action and first entry.
    expect({ withheld: await stateAt('withheld'), permitted: await stateAt('permitted') }).toEqual({
      withheld: { status: 'ok', action: 'await', first: 'await' },
      permitted: { status: 'ok', action: undefined, first: 'submit_human_response' },
    });
  });

  it('F6: realm-mcp-and-serve.md — a bad value stops realm mcp with one line and exit 1; serve’s start line and dev-mode warning (gate-answers-door-627 cell 19)', async () => {
    claim(
      'docs/reference/cli/realm-mcp-and-serve.md',
      'A gate-answers or form-wait value that is not valid stops it before it starts, with one line on standard error and exit code 1.',
    );
    // Executed by gate-answers-door-627 :: "cell 19 — dev mode warns …" and gate-answers-default-
    // programs :: "realm serve --dev warns …" (the warning under permitted only — the gate-answers
    // default, 2026-11-14); the order is serve.ts's (the listening lines, then these).
    claim(
      'docs/reference/cli/realm-mcp-and-serve.md',
      "After these lines, `realm serve` prints the gate-answers value it runs with, and, in dev mode when that value is `permitted`, `Warning: dev mode — authentication is disabled: any process on this machine can call this server's tools, the gate answer tool included.` (added after version 0.47.0).",
    );
    const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
    // Correction 2 (6.6 (d)): the order, executed — `realm serve --dev`'s stdout, in order.
    const order = await serveOrder(CLI);
    // (a) red when the value line or the warning prints before the listening lines, or the warning
    //     before the value line; (b) prints the index of each line.
    expect({
      listening: order.listening >= 0,
      valueAfter: order.value > order.listening,
      warningAfter: order.warning > order.value,
    }).toEqual({ listening: true, valueAfter: true, warningAfter: true });
    const mcp = (args: string[]) => {
      const r = spawnSync(process.execPath, [CLI, 'mcp', ...args], {
        env: {
          PATH: process.env['PATH'] ?? '',
          HOME: mkdtempSync(join(tmpdir(), 'realm-docs-627-mcp-')),
        },
        input: '',
        encoding: 'utf8',
        timeout: 60_000,
      });
      return { code: r.status, lines: r.stderr.trim().split('\n').length, out: r.stdout };
    };
    // (a) red when a bad value starts the server, exits 0, or prints more than one line; (b) prints
    //     the exit code, the count of stderr lines and stdout.
    expect({
      answers: mcp(['--gate-answers', 'nope']),
      wait: mcp(['--form-wait-seconds', '10']),
    }).toEqual({
      answers: { code: 1, lines: 1, out: '' },
      wait: { code: 1, lines: 1, out: '' },
    });
  }, 60_000);

  it('F5, F6: realm-run-reading.md — the To answer: line, the answer line, the token row (answer-record-627 executes each)', () => {
    const READING = 'docs/reference/cli/realm-run-reading.md';
    // Executed by answer-record-627 :: "cell 13: … the frozen question and the respond line".
    claim(READING, 'The `To answer:` line is printed while the question can be answered here.');
    // Executed by answer-record-627 :: "one phrase per route (W-i10)", :: "the absences (W-i2, W-i3,
    // W-i7)" — F5: the program part reads "did not name itself" when driven_by is ABSENT — and
    // :: "cell 25 — the principal by kind (W-i8) …; the client prompt (W-i5)".
    claim(
      READING,
      "Then the line says how the answer arrived, as its door declared it — `through the user's app, as a form`, `through Realm's MCP answer tool` or `through a terminal (realm run respond)`, each followed by `(as its door declared)` — and the program that recorded it: its channel, the name it runs as, and how that name is known. For an answer sent with one of `realm serve`'s named keys it reads `recorded by mcp-http, for <name> (from the server's key)`: the key's name, which is not what the server runs as (added after version 0.50.0). Then `given at <time>`: when the answer was given, in UTC to the second (added after version 0.49.0). An answer from a program that declared no route reads `through a route its program did not declare`; one from a program that did not name itself reads `as recorded by a program that did not name itself`; an answer recorded by an earlier version, or with no route, reads `how it arrived was not recorded`.",
    );
    claim(
      READING,
      "When the server's transport authenticated someone, the line adds `authenticated by API key <id>`, `through realm serve's shared token, which names no one`, or `with authentication turned off (dev mode)`; when the app was asked to have the person approve the call, `client prompt requested (anthropic/requiresUserInteraction); Realm cannot tell whether anyone approved`.",
    );
    // Executed by answer-record-627 :: "`realm run respond` records route cli …" (no token passed).
    claim(
      READING,
      "| `no claim token passed (a token is passed only from the conversation that opened the question — by Realm's MCP answer tool, or by the form sent by the call that opened it — or by a program that calls the library with it)` | No token was passed, over either door. |",
    );
  });

  it('F6: gates-and-trust.md — the five places, what the record keeps, the asked sentence', () => {
    const TRUST = 'docs/concepts/gates-and-trust.md';
    claim(
      TRUST,
      'A gate is answered by one call that names the run, the gate and the choice. There are five places it can come from:',
    );
    claim(
      TRUST,
      '- the form a chat app shows the person, on an MCP server whose gate-answers value is `asked`, the default (added after version 0.47.0);',
    );
    // Correction 2 (6.6 (c)): each place by the cell that records an answer through it.
    const PLACES = [
      // answer-record-627 :: "`realm run respond` records route cli and the principal absence …"
      '- the command line: `realm run respond <run-id> --gate <gate-id> --choice <choice>`;',
      // door-627 :: "cell 11 — … permitted’s tool is unmarked, and its answer records route mcp …"
      '- the MCP tool `submit_human_response`, on a server that lists it;',
      // form-627 :: "#627 W — the form path (cell 21)" (route mcp_form)
      '- the form a chat app shows the person, on an MCP server whose gate-answers value is `asked`, the default (added after version 0.47.0);',
      // slack-gate-notifier.test :: "exact match resolves gate and posts confirmation reply" — it
      // asserts the answer's entry records route slack (#819, item 28)
      '- a Slack thread, when `realm agent` is set up to post gates to Slack;',
      // run-prompt-route-627.test :: "`realm workflow run`’s gate prompt records route cli …"
      '- the prompt of `realm workflow run`, when you run by hand.',
    ];
    for (const place of PLACES) claim(TRUST, place);
    // "records how the answer arrived": answer-record-627 :: "`realm run respond` records route cli
    // …" and form-627 cell 21 (route mcp_form); #603 A3a: the rest of the sentence is
    // docs-603-a3a's. The default's sentence: this file's "who can answer follows the value" (the
    // tools per session) and door-627 :: "cell 11 — …" (no session lists a marked answer tool).
    claim(TRUST, 'Realm records how the answer arrived, and the account as Slack reports it.');
    claim(
      TRUST,
      "By default, no agent gets a tool that records a gate answer through Realm's MCP server: in an app that shows forms the person answers in the app's form; elsewhere a person answers in a terminal on the server's machine with `realm run respond`.",
    );
    const text = flat(readFileSync(join(ROOT, TRUST), 'utf8'));
    const list = text
      .slice(text.indexOf('There are five places it can come from:'))
      .split(' **In Slack, Realm checks who answers.**')[0]!;
    // (a) red when the page's list holds a place no cell above names, or drops one; (b) prints the
    //     list's items.
    expect(
      list
        .split(' - ')
        .slice(1)
        .map((item) => `- ${item.trim()}`),
    ).toEqual(PLACES.map(flat));
  });

  it('F6: connect-an-mcp-client.md and human-gates.md — the tool in each session; the terminal route; the form', () => {
    // Executed by this file's "who can answer follows the value" (present_question in a forms
    // session, neither tool under withheld) and its "the start lines" cell (the terminal route).
    claim(
      'docs/guides/connect-an-mcp-client.md',
      '`submit_human_response` is listed under `permitted` only. Under the default `asked`, in an app that shows forms, `present_question` takes its place; in an app without forms, and under `withheld`, neither is listed (added after version 0.47.0; changed after version 0.49.0: before, the agent kept `submit_human_response` in an app without forms).',
    );
    claim(
      'docs/guides/connect-an-mcp-client.md',
      '- Under `withheld`, you answer from a terminal: `realm run inspect <run_id>`, then `realm run respond <run_id> --gate <gate_id> --choice <choice>`.',
    );
    // Executed by form-627 cell 21 (the form, and its answer recorded) and this file's "who can
    // answer follows the value" (no tool under withheld).
    claim(
      'docs/guides/human-gates.md',
      "By default, no agent gets a tool that records a gate answer through Realm's MCP server: in an app that shows forms the person answers in the app's form; elsewhere a person answers in a terminal on the server's machine with `realm run respond`. Under `withheld`, no tool answers.",
    );
  });

  it('correction 2 (4.1, 4.5): the MCP README’s realm-mcp sentence (realm-mcp’s cells execute it)', () => {
    // Executed by door-627 :: "(A4) — `realm-mcp --gate-answers withheld` refuses the start" (no
    // flags, any refused) and :: "correction 2 (4.1) — realm-mcp judges its variables …" (both
    // variables judged; the start line on stderr).
    claim(
      'packages/mcp-server/README.md',
      '`realm-mcp` takes no flags and refuses any: set the gate-answers value, or the form wait, in the entry\'s `env` block (`"env": { "REALM_MCP_GATE_ANSWERS": "withheld" }`, `REALM_MCP_FORM_WAIT_SECONDS`), or run `realm mcp --gate-answers <value>`. It judges both variables before it starts, and prints its start line on stderr.',
    );
  });

  it('F7: the CHANGELOG’s upgrade sentence for a store shared with 0.47.0, kept as the 0.48.0 record (its behaviour pin left with skew-627 in c10a-1a: a 0.47.0 Realm cannot open the SQLite store)', () => {
    claim(
      'CHANGELOG.md',
      "A store shared with version 0.47.0: its `realm run advance` prints the program that recorded an answer as the run's `Last recorded driver:`, because this version stamps `driven_by` on answers and 0.47.0 does not skip them; 0.46.0 is unaffected.",
    );
  });
});

describe('#627 W correction 2 (Part 6) — the claims still missing', () => {
  it('6.4: other step text and quick_start are forwarded as written, under withheld', async () => {
    const h = await makeTempHome();
    homes.push(h);
    const workflowStore = h.home.workflowStore;
    await workflowStore.register(
      loadWorkflowFromString(
        [
          'id: qs627',
          'name: qs627',
          'version: 1',
          'protocol:',
          '  quick_start: Start with the draft.',
          'steps:',
          '  write:',
          '    description: Write.',
          '    execution: agent',
          '    instructions: Write the note.',
        ].join('\n'),
      ),
    );
    const runStore = h.home.runStore;
    const server = createRealmMcpServer({
      runStore,
      traceBufferStore: h.home.traceBufferStore,
      failedAttemptStore: h.home.failedAttemptStore,
      workflowStore,
      gateAnswers: 'withheld',
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'docs-627-qs', version: '0' });
    await Promise.all([server.connect(st), client.connect(ct)]);
    const p = JSON.parse(
      (
        (await client.callTool({
          name: 'get_workflow_protocol',
          arguments: { workflow_id: 'qs627' },
        })) as { content: Array<{ text: string }> }
      ).content[0]!.text,
    ) as { quick_start: string; steps: Array<{ instructions?: string }> };
    // (a) red when an ordinary step's instructions or the authored quick_start are labelled or
    //     changed; (b) prints both texts.
    expect({ quick: p.quick_start, step: p.steps[0]?.instructions }).toEqual({
      quick: 'Start with the draft.',
      step: 'Write the note.',
    });
  });

  it('6.6 (a): the root README’s four changed sentences', async () => {
    // :21 and :148 — the count by session, executed here (one tool fewer where no answer tool is
    // listed: under withheld, and under the default for a client that shows no forms).
    claim(
      'README.md',
      '| `@sensigo/realm-mcp` | [![npm](https://img.shields.io/npm/v/@sensigo/realm-mcp)](https://www.npmjs.com/package/@sensigo/realm-mcp) | `realm-mcp` MCP server — 12 tools (11 without an answer tool) |',
    );
    // :148 (6.1): the per-request door's tools — http-door-627 :: "a server built per request …".
    claim(
      'README.md',
      'Once connected the agent has access to up to 12 tools: `list_workflows`, `get_workflow_protocol`, `start_run`, `start_run_batch`, `execute_step`, `advance_run`, `submit_human_response` (under `permitted` only; `present_question` in its place under the default `asked` with a forms client of `realm mcp` (never on `realm serve`, which sends no forms); neither under `withheld`, or under `asked` with a client that shows no forms, which list 11), `get_run_state`, `get_workflow_schema`, `abandon_run`, `create_workflow`, and `append_trace`',
    );
    // :40 — the bin and `realm mcp` list the same tools: executed here, over stdio.
    claim(
      'README.md',
      '`realm-mcp` bin — it runs the same server and the same tools, but resolves neither',
    );
    // :204 — a link; its words name no count.
    claim(
      'README.md',
      '- [MCP reference](docs/reference/mcp/tools.md) — the tools and their replies',
    );
    const count = async (g: 'asked' | 'permitted' | 'withheld', forms: boolean) =>
      (await (await session(g, forms)).tools()).length;
    const listed = async (entry: string, args: string[]) => {
      const client = new Client({ name: 'docs-627-readme', version: '0' });
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [entry, ...args],
          env: {
            PATH: process.env['PATH'] ?? '',
            HOME: mkdtempSync(join(tmpdir(), 'realm-docs-627-readme-')),
          },
        }),
      );
      try {
        return (await client.listTools()).tools.map((t) => t.name).sort();
      } finally {
        await client.close();
      }
    };
    const BIN = fileURLToPath(new URL('../../../mcp-server/dist/bin.js', import.meta.url));
    const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
    const bin = await listed(BIN, []);
    const cli = await listed(CLI, ['mcp']);
    // (a) red when a session lists another number of tools, or the bin and `realm mcp` differ;
    //     (b) prints the counts and both lists.
    expect({
      counts: [
        await count('asked', true),
        await count('asked', false),
        await count('permitted', false),
        await count('withheld', false),
      ],
      sameTools: { bin, cli },
    }).toEqual({ counts: [12, 11, 12, 11], sameTools: { bin: cli, cli } });
  }, 60_000);

  it('6.6 (b): the CHANGELOG’s E8 quote (answer-record-627 :: "`realm run respond` records route cli …" prints it)', () => {
    claim(
      'CHANGELOG.md',
      'a token not passed reads "none passed (a token is passed only by Realm\'s MCP answer tool, from the conversation that opened the question, or by a program that calls the library with it)".',
    );
  });

  it('6.8: realm-workflow.md — the ⚠ lines for copies the table cannot list, and the SCHEMA column', () => {
    const WF = 'docs/reference/cli/realm-workflow.md';
    // Executed by answer-record-627 :: "`realm workflow list` names a newer copy by its class …" (the
    // later version) and workflow-list.test's legacy cell (the older version). #616 PR-2c c12: the
    // store's three kinds by workflow id — workflow-list-classes.test (the damaged copy, planted with
    // the store's `plantRegistryRow`; the older cohort's shape, K8) and docs-616-c12.test.ts C8 (all
    // three on the built CLI).
    claim(
      WF,
      '| `SCHEMA` | The format of the stored copy, and whether it is the format this version of Realm writes. A copy a later or an older version of Realm registered is never in the table: it is counted under the ⚠ lines. |',
    );
    claim(
      WF,
      'The text output counts the copies it cannot list on its last line, and names them on standard error, one ⚠ line per kind, each ending ` — realm cannot audit what it cannot read.`:',
    );
    claim(
      WF,
      '⚠ 1 workflow in the registry was registered by a later version of Realm: new — realm cannot audit what it cannot read.',
    );
    // #819 (U4): the way out — workflow-list.test :: "L2 …" and workflow-list-classes :: "K8 …".
    claim(
      WF,
      '⚠ 1 workflow in the registry was registered by an older version of Realm: old; re-register each from its source (realm workflow register <path-to-workflow>) — realm cannot audit what it cannot read.',
    );
    // The third kind: workflow-list-classes.test (the pointer arm, K3).
    claim(
      WF,
      '⚠ 1 workflow in the registry has a damaged stored copy: bad — realm cannot audit what it cannot read.',
    );
  });

  it('6.11: the amended CHANGELOG bullets, sentence by sentence (each names its cells)', () => {
    const C = 'CHANGELOG.md';
    // gate-answers-door-627 :: the 4.3 rows and door-627's 4.3 library cell; w-627's judged-once
    // cells (an empty variable is unset).
    claim(C, 'An empty flag or option is refused; an empty variable stays unset.');
    // gate-answers-door-627's 4.2 rows; door-627's 4.2 library cell.
    claim(
      C,
      'A form-wait value is refused at start wherever no form is sent: under `withheld` or `offered`, on `realm serve`, and with `statelessHttp`.',
    );
    // door-627's 4.1 cells (the built bin).
    claim(C, '`realm-mcp` reads both variables, judges them at start and prints its start line.');
    // gate-answers-door-627 :: 8.6 (i).
    claim(
      C,
      'A start line whose `asked` is set by a flag or the variable names that source, and says the default is also asked.',
    );
    // form-627 :: 2.1's form cell (the text) and 1.1 (a), (b) (the deadline); 1.4's per-cause rows.
    claim(C, "The form's text is the gate's message, or, for a gate with none, the step's prompt.");
    claim(
      C,
      "A question whose deadline only reports its expiry (a gate with no `on_expiry`) is still sent as a form, and the form waits the server's form wait.",
    );
    claim(
      C,
      'When a form ends without an answer, the reply says how: Realm stopped waiting, the person closed it, its value was not one of the choices, the app ended it, or the answer could not be written.',
    );
    // #790 (01's CHANGELOG text, word for word): executed by separation/separation-790.test.ts — the
    // spy after every cell and :: "S2" (only the list and check modes run; no switch, no password,
    // no login connection), the sudo / doas / polkit / su cells (each way read), condition 3's cells
    // (the six engines and the groups), :: "W-x3a" / "W-x3b" (the sentence and what it lists),
    // :: "P0: a way that reads unknown …" with the pam_succeed_if, Alpine and pkcheck-error cells
    // (unknown, and the sentence not printed); separation-check-627 :: "the whole output" (no server).
    claim(C, 'No server is started; a bad value exits 1.');
    // #819 (08, B F10): sudo's three modes, `-V` included — the spy's shapes.
    // #819 Unit A, the capped correction (Part 2; rev 5.1): the exception after "not printed" —
    // separation-790 :: "the grid, …" (each policy), :: "rev 5.1 (IA 2’s finding …)", :: "the
    // audit’s `Defaults!` case …", :: "the guard and its mirror …".
    // #819 Unit A re-pin (A8): "and a user's groups with `id -G`" — separation-790 :: the spy's shapes
    // and "S3 …" (its id row); "#819 Unit A" :: "A3: …".
    claim(
      C,
      "Condition 2 asks sudo (`-V`, `-n -l` and `-n -ll`), doas (`-C`) and polkit (`pkcheck`, with no interaction) in their version, list and check modes, looks users and groups up with `getent` and a user's groups with `id -G` (on macOS, `dscl` for a user's shell), and reads su's login rules from their files — it never switches user, never asks for a password and never opens a login connection; condition 3 (`root_engine`) checks six engines that run containers or machines as root (Docker, LXD, Incus, Podman, libvirt and containerd) and the groups that reach them or the disks; the check says an agent cannot record a gate answer only when every way it found needs a credential or is not allowed, and lists what no program can see from that login; a rule it does not recognise, a file it cannot read, or a tool's error reads \"unknown\", and the sentence is not printed, unless sudo already reads yes, or the unknown is only whether a rule that needs a password runs as the service user or root, or with a group that user is in, another rule does, and sudo would ask the same password either way (under the default, `rootpw` and `runaspw`; under `targetpw` only when rules already run as both, and never for a group after the `:`).",
    );
    // #819 correction 1 (SEP-00 Words): separation-790 :: "C-2", "C-6 (01b #6) …", "C-13 (a) …"
    // (unknown unless yes, and twice), :: "C-1 (A BLOCKING 1) …" (askpass), :: "C-17 (e) …"
    // (any case), :: "C-18 (f) …" (the group source), :: "#819 correction 1 C-20 …" (clause (g)).
    // #819 follow-up 2: separation-790 :: the "#819 follow-up 2 — the class …" cells (members 2 and 3, A B4), C-20 (clause (g)).
    // #819 follow-up 3 (A B4): the group-name clause — separation-790 :: "the audit’s S2 (Q1a) …"
    // (primary group, any case) and "the audit’s S2, recorded (Q1b) …" (a secondary group not seen).
    // #819 Unit A re-pin (A8): the listing read as sudo prints it — sudo-corpus :: T1, separation-790
    // "#819 Unit A" :: "A1: …"; "cannot split" — :: "P2 …", "A4: …"; runaspw by name — :: "A6: …";
    // the exact read by gid and by name — :: "A3: … by gid …", "… by name …"; the fallback —
    // :: "A3: … each fallback …", C-18, C-20 (the members the system lists).
    // The Unit A correction re-pin: "on each version" — separation-790 "the Unit A correction" :: the
    // three "C1: …" cells, sudo-corpus :: T1 rows I81, I82; "another setting" (C6) — :: "P2 …"; the
    // fallback's case gap (C2) — :: "C2: where `id -G` cannot be read …", "C2’s scope …", "C2: no
    // case gap …", "C2: yes still beats unknown …".
    // #819 Unit A, the capped correction: runaspw's other user — separation-790 :: "(svc) with a
    // password under runaspw …"; which list — :: "(a) match_group_by_gid does not apply to a run-as
    // group list …"; the exception — :: "the grid, …"; targetpw's group way — :: "(b) and Part 9 …",
    // :: "(b) the sentence names this login’s password …".
    claim(
      C,
      "A sudo Defaults setting or long-format option the check does not read makes sudo's reading unknown, unless sudo already reads yes, with sudo's own line, and so does a setting it acts on, listed twice with different values (issue #819); the stack `pam_askpass_service` names is read too; sudo's listing is read as sudo prints it on each version, and a Defaults setting it cannot split (a value with a space that ends in a backslash, or holds a backslash before a quotation mark, prints the same as another setting) reads unknown unless sudo already reads yes; under `runaspw`, `runas_default` is looked up by name, as sudo looks it up, and another user's password is named; run-as user names match in any case, as sudo matches them; a run-as group is compared with the service user's groups as sudo reads them, which `id -G` lists — a `%group` in a rule's user list by gid under `match_group_by_gid` and by name otherwise, a group after the `:` of its run-as list by name alone, each in any case unless `!case_insensitive_group` is listed — and where `id -G` gives no answer that holds the service user's primary group, with the service user's primary group and the group `getent` finds (unless `!case_insensitive_group` is listed, or `match_group_by_gid` for a `%group`, in any case); when `id -G` cannot be read, unless `!case_insensitive_group` is listed, or `match_group_by_gid` for a `%group`, a run-as group that does not hold the user by its list or primary group reads unknown, since a secondary group named only in another case is not seen, unless sudo would ask the same password either way, as above; under `targetpw` a way through a run-as group asks the password of the user it runs as — this login's for `sudo -g` alone, and each plain user name's the rule lists — and the check names those passwords; a run-as group that does not list the service user is then read as not holding it only when the `group` and `initgroups` lines of `/etc/nsswitch.conf`, read as glibc reads them, list local sources, and the sentence then adds that the members the system lists for each group read are all of its members.",
    );
    // #819 Unit A, the capped correction: the su sentence — separation-790 :: "#819 Unit A, the capped
    // correction: su toward root" (each branch, the stacks once, the differential's shape, the typical
    // server); root's "not empty" — :: "W-x3a", :: "W-x3b" (re-pinned); the core change — core
    // separation-790 :: "(a), #819 Unit A, the capped correction (Part 7) …", separation-790 :: "the
    // runas_default user’s password" and "(b) and Part 9 …" (named_user readings).
    claim(
      C,
      "su is read toward root as well as toward the service user, since root can become that user, so condition 2 lists su toward root, and root's condition in the sentence also says its password is not empty.",
    );
    claim(
      C,
      "In `@sensigo/realm`, `SWITCH_WHOSE` gains `named_user`, and a switch-path reading and clause (a) gain an optional `user`: the password of a user other than this login, the service user or root (`runaspw`'s `runas_default` user, or a user a `targetpw` group way runs as).",
    );
    // #819 Unit A correction 3 (C5; the review's §7): Rocky's line — sudo-corpus :: "#819 Unit A, the
    // capped correction (Part 4): Rocky's stock PAM line is read"; the global !authenticate —
    // separation-790 :: "Part 5: a global !authenticate reads yes only with a rule …", :: "(c) the words
    // …" (the group way); `Defaults>` — separation-790 :: "Part 6: `Defaults>T !authenticate` counts
    // only for a user a rule runs as"; real sudo: plans/issue-627/w/unit-a/c2-ia2/probe (P5, P6).
    claim(
      C,
      "Rocky Linux's stock `pam_unix.so try_first_pass nullok` line is read, so the stronger sentence prints on a stock Rocky Linux host.",
    );
    claim(
      C,
      'A global `Defaults !authenticate` reads yes only beside a rule that runs as the service user or root, or with a group the service user is in; with none it reads not allowed.',
    );
    claim(
      C,
      'A `Defaults>user !authenticate` line counts only for a user a rule runs as: a rule that reaches the service user only through its run-as groups never counts, since sudo applies no such line to a group way.',
    );
    // separation-check-627 :: 8.5's header cell and #819's "C4: a store this login cannot open — the
    // header says so"; the condition lines (condition 7's two files); #819's "C4: the economics line
    // — …" (its three branches).
    // #819 follow-up 2 (walk --check wording): separation-check-627 :: the "#819 follow-up 2 — the walk’s --check wording …" cells.
    // #819 Unit A re-pin (A9, W-856CR-06): "The header" → "The "Measured for …" line" — the tests call
    // the first line "the header"; this is the line separation-check-627 :: "C4: …" pins.
    claim(
      C,
      'The "Measured for …" line says when no store was found, and when the store cannot be opened; condition 7\'s "no" names the two settings files it looked at; the store\'s time basis is marked "(fact)"; a condition the check reads nothing for is "not measured"; the economics line says whether this login can change the `realm.yaml` it read, when that file names no `runner.cache.economics`, and a `--project` folder that is not there reads unknown (no such folder).',
    );
    // #819 Unit B: separation-check-627 :: "#819 Unit B: the words" — "1. the header …", "2. the
    // summary …" and "3. condition 2's line …" (a)–(h).
    claim(
      C,
      'The separation check\'s first line reads "Separation: unknown" when the check cannot tell which separation holds; its summary says "is unknown" and "was not measured" as the condition lines do; and condition 2 prints "as above" in place of how an entry was read when it was read the same way as the entry before it.',
    );
    // w-627 :: "correction 1 (C1): … is refused with VALIDATION_OPTION_INVALID".
    claim(
      C,
      '`submitHumanResponse` refuses an empty `route`, or a `principal` it cannot read (`VALIDATION_OPTION_INVALID`).',
    );
    // w-627's one-reading cell (getSync's code and the listing's class, per copy).
    // #819: core unanswerable-819 :: "U2: a current-format copy whose steps is not an object …" and
    // "U3: a copy with no schema_version is the older cohort's only in its shape …"; (U4) the
    // re-register words — workflow-list.test :: "L2 …".
    claim(
      C,
      'A `schema_version` that is not a number, a copy with no string `id`, a copy at the current format whose `steps` is not an object, or a copy with no `schema_version` that is not the shape older versions wrote (a string `name` and a number `version`) marks the copy as damaged (`RESOURCE_FORMAT_INVALID`), never as one an older Realm registered (issue #819 for the last two). A copy an older Realm registered is listed with the copies Realm cannot read, as class `legacy`; `realm workflow list` says to re-register each from its source.',
    );
    // registrar-probe C-e…C-e3 (the register way with its path); ways-renderer 3.2 and
    // answer-record-627's 3.2 cells (the command); fence-predicate and append-trace-627's 8.1 cells.
    claim(
      C,
      "A run whose registered copy cannot be read offers the repair — the `register` way, with the copy's path — never the answer; the terminal command for it is `realm workflow validate --registered <id>`.",
    );
    claim(
      C,
      "A trace refused for a step that waits at its own question says so, and names that question's answer way.",
    );
    // door-627's 8.6 (g) and (h) cells.
    claim(
      C,
      "They read `gate.agent_hint` when the reply has one; under `asked` with forms they say the user's app shows the question as a form.",
    );
    // answer-record-627's 8.2 cell (the route), its prompt-line and absence cells (2.2, 8.3, E6, 2.1).
    claim(C, 'A route a program passes is quoted on one line.');
    claim(
      C,
      "The question line reads a gate with no message as its step's prompt, from the workflow as registered now, and says so; when there is nothing to show, it says why.",
    );
    // door-627 :: "(A4) — `realm-mcp --gate-answers withheld` refuses the start".
    claim(
      C,
      "Version 0.47.0 ignored them. Set `REALM_MCP_GATE_ANSWERS` or `REALM_MCP_FORM_WAIT_SECONDS` in the MCP client's `env` block, or run `realm mcp` with the flag.",
    );
  });
});

describe('#627 W — the CHANGELOG’s lines are under their headings (Part L)', () => {
  it('BREAKING and Changed under Changed; the new parts under Added; none under Fixed', () => {
    const text = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
    // the section that holds them: `[Unreleased]` until 0.48.0's release renames it, then `[0.48.0]`
    const from = text.includes('\n## [0.48.0]')
      ? text.indexOf('\n## [0.48.0]') + 1
      : text.indexOf('## [Unreleased]');
    const unreleased = text.slice(from, text.indexOf('\n## [', from + 5));
    const section = (h: string) => {
      const start = unreleased.indexOf(`### ${h}`);
      const end = unreleased.indexOf('\n### ', start + 4);
      return unreleased.slice(start, end === -1 ? undefined : end);
    };
    const w = (part: string) =>
      part
        .split('\n- ')
        .filter((b) => b.includes('(issue #627)'))
        .map((b) => b.split('**')[1]);
    // (a) red when a bullet sits under the wrong heading; (b) prints each heading's #627 bullets.
    expect({
      added: w(section('Added')),
      changed: w(section('Changed')),
      fixed: w(section('Fixed')),
    }).toEqual({
      added: [
        'How the MCP door handles gate answers is one setting (issue #627).',
        'Questions go to the person as a form in the chat app (issue #627).',
        '`realm mcp --check` and `realm serve --check` (issue #627).',
        'The `initialize` result names the gate-answers value (issue #627).',
        'Each answer records how it arrived (issue #627).',
        'A load note for author text that names an answer tool (issue #627).',
        'A code for a workflow a later Realm registered (issue #627).',
      ],
      changed: [
        "BREAKING — the MCP door's default is `asked` (issue #627).",
        "BREAKING — the published reply types gain W's members (issue #627).",
        'The loader and the registry refuse what this version cannot hold (issue #627).',
        'Every MCP tool carries annotations and a title (issue #627).',
        "The protocol says what the session's way means (issue #627).",
        "Author text is labelled as the author's (issue #627).",
        "`realm run inspect`'s answer line (issue #627).",
        '`realm-mcp` refuses any argument (issue #627).',
      ],
      fixed: [],
    });
  });
});
