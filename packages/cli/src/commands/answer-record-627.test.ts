// answer-record-627.test.ts — #627 W, Part G on the CLI door: `realm run respond` records route
// `cli` with the principal's absence `not_a_server_door` (cell 5, CLI half; the `realm workflow run`
// prompt's cell is run-prompt-route-627.test.ts); inspect's answer line names the route by its
// door's words (W-i10), the program, the principal by kind (W-i8; cell 25's rendering) and the client
// prompt (W-i5), and its absences (W-i2, W-i3, W-i7); one answerer phrase for inspect and respond (cell 20); inspect's open-gate block
// (cell 13: the frozen question, its absences, and the respond line); the `newer` readers (MA 3's W-r2
// arms: `list --stuck`'s class word, `validate --registered`'s arm).
//
// The record cells run the built `realm` with a fresh HOME. Every assertion carries (a) the change
// that turns it red and (b) what it prints on failure: lines and record fields — never a token.
import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  CURRENT_WORKFLOW_SCHEMA_VERSION,
  advanceRun,
  answerArrivalOf,
  instantText,
  loadWorkflowFromString,
  type AnswerView,
} from '@sensigo/realm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { answererPhrase, renderAnswerLine } from '../lib/holder-render.js';
import { answererClause } from './respond.js';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';
import { letGoOfVersion } from '../test-support/run-version.js';
import { plantRegistryRow } from '@sensigo/realm-store-sqlite/test-support';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));

const YAML = (message = true) =>
  [
    'id: rec627',
    'name: rec627',
    'version: 1',
    'steps:',
    '  q:',
    '    description: Ask.',
    '    execution: auto',
    '    trust: human_confirmed',
    '    gate:',
    '      choices: [approve, reject]',
    ...(message ? ['      message: Ship it?'] : []),
    '  after:',
    '    description: After.',
    '    execution: agent',
    '    depends_on: [q]',
  ].join('\n');

/** Every handle `home()` opened, cleaned after each cell. */
const homes: TempHome[] = [];
afterEach(async () => {
  for (const t of homes.splice(0)) await t.cleanup();
});

/** A fresh HOME with the workflow registered and one run opened at its question. */
async function home(message = true) {
  const handle = await makeTempHome();
  homes.push(handle);
  const dir = handle.root;
  const def = loadWorkflowFromString(YAML(message));
  await handle.home.workflowStore.register(def);
  const store = handle.home.runStore;
  const { record: run } = await store.create({
    workflowId: def.id,
    workflowVersion: 1,
    params: {},
  });
  await advanceRun(store, def, { runId: run.id });
  const gateId = (await store.get(run.id)).record.pending_gate!.gate_id;
  const realm = (args: string[], env: Record<string, string> = {}) => {
    const r = spawnSync(process.execPath, [CLI, ...args], {
      env: { PATH: process.env['PATH'] ?? '', HOME: dir, ...env },
      encoding: 'utf8',
      timeout: 60_000,
    });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  return { dir, def, store, runId: run.id, gateId, realm, handle };
}

describe('#627 W — the CLI door records its route (cell 5, CLI half)', () => {
  it('`realm run respond` records route cli and the principal absence not_a_server_door, and inspect says so in its door’s words', async () => {
    const h = await home();
    const r = h.realm(
      ['run', 'respond', h.runId, '--gate', h.gateId, '--choice', 'approve', '--by', 'alice'],
      {
        REALM_OPERATOR: 'ops',
      },
    );
    const entry = (await h.store.get(h.runId)).record.evidence.find(
      (e) => e.kind === 'gate_response',
    );
    const inspected = h.realm(['run', 'inspect', h.runId]);
    // (a) red when the route parameter is dropped, the principal absence is not written, or the
    //     door's words are not the CLI's; (b) prints the exit, the record's facts and the line.
    expect({
      code: r.code,
      answer: entry?.answer,
      principal: entry?.principal,
      driver: entry?.driven_by,
      line: inspected.out
        .split('\n')
        .find((l) => l.trim().startsWith('Answer: '))
        ?.trim(),
    }).toEqual({
      code: 0,
      answer: { route: 'cli' },
      principal: { absent: 'not_a_server_door' },
      driver: { by: 'ops', by_source: 'ambient', channel: 'respond' },
      // #729 PR-6a (B8): the name quoted, and when the answer was given after the route part.
      line: `Answer: approve · answered by "alice" (as stated) · through a terminal (realm run respond) (as its door declared), recorded by respond, running as ops (from REALM_OPERATOR) · given at ${instantText(Date.parse(String(entry?.completed_at)))} · no claim token passed (a token is passed only from the conversation that opened the question — by Realm's MCP answer tool, or by the form sent by the call that opened it — or by a program that calls the library with it)`,
    });
  }, 60_000);
});

describe('#627 W — inspect’s answer line (W-i1…W-i8, W-i10)', () => {
  const view = (over: Partial<AnswerView> = {}): AnswerView => ({
    choice: 'approve',
    answered_by: { by: null, absent_cause: 'not_stated' },
    claim_proof_absent: 'proof_not_recorded',
    ...over,
  });
  const line = (entry: Record<string, unknown>) => renderAnswerLine(view(), answerArrivalOf(entry));
  const DRIVER = { by: 'host', by_source: 'derived', channel: 'mcp-stdio' };

  it('one phrase per route (W-i10); an unknown route by its id; never the id for a known route', () => {
    // (a) red when a known route renders its id, or a route renders another's words; (b) prints each.
    expect({
      form: line({
        answer: { route: 'mcp_form', shown: { renderer: 'realm-mcp-form/1' } },
        driven_by: DRIVER,
      }),
      mcp: line({ answer: { route: 'mcp' }, driven_by: DRIVER }),
      cli: line({ answer: { route: 'cli' }, driven_by: DRIVER }),
      // #819 (item 28): Slack is a route this version's own door declares — its own words.
      slack: line({ answer: { route: 'slack' }, driven_by: DRIVER }),
      unknown: line({ answer: { route: 'pager' }, driven_by: DRIVER }),
    }).toEqual({
      form: "Answer: approve · answered by (not stated) · through the user's app, as a form (as its door declared), recorded by mcp-stdio, running as host (from the OS user) · no claim token recorded",
      mcp: "Answer: approve · answered by (not stated) · through Realm's MCP answer tool (as its door declared), recorded by mcp-stdio, running as host (from the OS user) · no claim token recorded",
      cli: 'Answer: approve · answered by (not stated) · through a terminal (realm run respond) (as its door declared), recorded by mcp-stdio, running as host (from the OS user) · no claim token recorded',
      slack:
        'Answer: approve · answered by (not stated) · through a Slack thread (as its door declared), recorded by mcp-stdio, running as host (from the OS user) · no claim token recorded',
      unknown:
        'Answer: approve · answered by (not stated) · through route "pager" (as its door declared), recorded by mcp-stdio, running as host (from the OS user) · no claim token recorded',
    });
  });

  it('correction 2 (8.2): an embedder’s route with a newline and a terminal sequence is quoted on one line', () => {
    const answer = line({ answer: { route: 'x\n\u001b[2Jy' }, driven_by: DRIVER });
    // (a) red when the route is printed raw (the newline breaks the line; the sequence clears the
    //     screen); (b) prints whether any control character is left and the route part.
    expect({
      // eslint-disable-next-line no-control-regex -- the control characters are what is checked
      rawControl: /[\u0000-\u001f\u007f-\u009f]/.test(answer),
      route: answer.split(' · ')[2],
    }).toEqual({
      rawControl: false,
      route:
        'through route "x\\n\\u001b[2Jy" (as its door declared), recorded by mcp-stdio, running as host (from the OS user)',
    });
  });

  it('the absences: no program (W-i2), no route recorded (W-i3, no program part), a route not declared (W-i7); a stated program name reads "named by the program that runs Realm"', () => {
    // (a) red when an absence is rendered as a route, or the program part shows with no route;
    //     (b) prints each line.
    expect({
      noDriver: line({ answer: { route: 'mcp' } }),
      noRoute: line({ driven_by: DRIVER }),
      undeclared: line({
        answer: { absent: 'route_not_declared' },
        driven_by: { by: 'embedder', by_source: 'stated', channel: 'lib' },
      }),
    }).toEqual({
      noDriver:
        "Answer: approve · answered by (not stated) · through Realm's MCP answer tool (as its door declared), as recorded by a program that did not name itself · no claim token recorded",
      noRoute:
        'Answer: approve · answered by (not stated) · how it arrived was not recorded · no claim token recorded',
      undeclared:
        'Answer: approve · answered by (not stated) · through a route its program did not declare, as recorded by lib, running as embedder (named by the program that runs Realm) · no claim token recorded',
    });
  });

  it('cell 25 — the principal by kind (W-i8), nothing for the other absences; the client prompt (W-i5); a shared token is never an identity', () => {
    const facts = { answer: { route: 'mcp' }, driven_by: DRIVER };
    const tail = (entry: Record<string, unknown>) =>
      line({ ...facts, ...entry })
        .split(' · ')
        .slice(3, -1);
    // (a) red when a principal renders for a door that authenticates no one, the shared token is
    //     shown as a name, or the prompt request is dropped; (b) prints each middle part.
    expect({
      apiKey: tail({ principal: { kind: 'api_key', id: 'key_7' } }),
      sharedToken: tail({ principal: { kind: 'shared_token' } }),
      dev: tail({ principal: { absent: 'door_authentication_disabled' } }),
      stdio: tail({ principal: { absent: 'door_authenticates_no_principal' } }),
      notPassed: tail({ principal: { absent: 'principal_not_passed' } }),
      cli: tail({ principal: { absent: 'not_a_server_door' } }),
      prompted: tail({ client_prompt_requested: true }),
    }).toEqual({
      apiKey: ['authenticated by API key key_7'],
      sharedToken: ["through realm serve's shared token, which names no one"],
      dev: ['with authentication turned off (dev mode)'],
      stdio: [],
      notPassed: [],
      cli: [],
      prompted: [
        'client prompt requested (anthropic/requiresUserInteraction); Realm cannot tell whether anyone approved',
      ],
    });
  });

  it('cell 20 — one answerer phrase: inspect’s line and respond’s Responded: clause say the same words', () => {
    const by = { by: 'alice', by_source: 'stated' as const };
    // (a) red when respond.ts keeps a second phrase (a different label); (b) prints both parts.
    expect({
      inspect: renderAnswerLine(view({ answered_by: by }), answerArrivalOf({})).split(' · ')[1],
      respond: answererClause(view({ answered_by: by }), true).replace(' | ', ''),
      phrase: `answered by ${answererPhrase(by, 'as stated')}`,
    }).toEqual({
      // #729 PR-6a (B4): one quoting for both.
      inspect: 'answered by "alice" (as stated)',
      respond: 'answered by "alice" (as stated)',
      phrase: 'answered by "alice" (as stated)',
    });
  });
});

describe('#627 W — cell 13: inspect’s open-gate block', () => {
  it('the frozen question and the respond line; the message comes from the record, never the live definition', async () => {
    const h = await home();
    // Edit the registered definition's message after the gate opened: inspect must not read it.
    const edited = loadWorkflowFromString(YAML().replace('Ship it?', 'Edited later.'));
    await h.handle.home.workflowStore.register(edited);
    const out = h.realm(['run', 'inspect', h.runId]).out.split('\n');
    const at = out.findIndex((l) => l.startsWith('Gate: q'));
    // (a) red when the message is read from the live definition, or the respond line is dropped;
    //     (b) prints the block.
    expect(out.slice(at + 1, at + 4)).toEqual([
      '  Question: "Ship it?"',
      '  Choices: approve, reject',
      `  To answer: realm run respond ${h.runId} --gate ${h.gateId} --choice <one of: approve, reject>`,
    ]);
  }, 60_000);

  it('the two absences: a gate that declares no message; a gate an earlier version opened without keeping it', async () => {
    const none = await home(false);
    const legacy = await home(true);
    const { record: record } = await legacy.store.get(legacy.runId);
    const { resolved_message: _gone, ...gate } = record.pending_gate!;
    await legacy.store.update({ ...record, pending_gate: gate });
    const questionOf = (h: Awaited<ReturnType<typeof home>>) =>
      h
        .realm(['run', 'inspect', h.runId])
        .out.split('\n')
        .find((l) => l.startsWith('  Question:'));
    // (a) red when an absence prints the live definition's words, or the two read the same; (b)
    //     prints both lines.
    expect({ none: questionOf(none), legacy: questionOf(legacy) }).toEqual({
      // Correction 2 (2.1): its step declares no prompt either.
      none: '  Question: none — the gate declares no message and its step no prompt',
      legacy:
        '  Question: not recorded — this gate was opened by a version of Realm that did not keep its message',
    });
  }, 60_000);
  it('correction 2 (2.1): a prompt-only gate → the step’s prompt, labelled as read from the workflow as registered now', async () => {
    const h = await home(false);
    await letGoOfVersion(h.store, h.runId);
    const withPrompt = loadWorkflowFromString(
      YAML(false).replace(
        '    trust: human_confirmed\n',
        '    trust: human_confirmed\n    prompt: Ship the release to production?\n',
      ),
    );
    await h.handle.home.workflowStore.register(withPrompt);
    const line = h
      .realm(['run', 'inspect', h.runId])
      .out.split('\n')
      .find((l) => l.startsWith('  Question'));
    // (a) red when inspect prints "none" for a gate whose step declares a prompt; (b) prints the line.
    expect(line).toBe(
      `  Question (the step's prompt, from the workflow as registered now): "Ship the release to production?"`,
    );
  }, 60_000);

  it('correction 2 (2.1): a prompt that cannot be rendered → "not shown", never a thrown error', async () => {
    const h = await home(false);
    await letGoOfVersion(h.store, h.runId);
    // The renderer throws only in strict mode, so the one input that makes the composer throw is a
    // registered copy whose prompt is not a string.
    const parsed = (await h.handle.home.workflowStore.get('rec627')) as unknown as {
      steps: Record<string, Record<string, unknown>>;
    };
    parsed.steps['q']!['prompt'] = 42;
    await h.handle.home.workflowStore.register(parsed as never);
    const r = h.realm(['run', 'inspect', h.runId]);
    // (a) red when inspect throws on the prompt (exit 1, no Question line); (b) prints the exit and
    //     the line.
    expect({
      code: r.code,
      line: r.out.split('\n').find((l) => l.startsWith('  Question')),
    }).toEqual({
      code: 0,
      line: "  Question: not shown — the step's prompt could not be rendered",
    });
  }, 60_000);

  it('correction 2 (8.3): the gate’s step is not in a readable definition → "not shown", never "none"', async () => {
    const h = await home(false);
    await letGoOfVersion(h.store, h.runId);
    const without = loadWorkflowFromString(
      [
        'id: rec627',
        'name: rec627',
        'version: 1',
        'steps:',
        '  other:',
        '    description: Other.',
        '    execution: agent',
      ].join('\n'),
    );
    await h.handle.home.workflowStore.register(without);
    const line = h
      .realm(['run', 'inspect', h.runId])
      .out.split('\n')
      .find((l) => l.startsWith('  Question'));
    // (a) red when a missing step reads as "the gate declares no message"; (b) prints the line.
    expect(line).toBe(
      "  Question: not shown — the gate's step is not in the workflow's definition",
    );
  }, 60_000);

  it('correction 1 (E6): no frozen message and a definition that cannot be read → "not shown", never "none"', async () => {
    const h = await home(false);
    await letGoOfVersion(h.store, h.runId);
    await h.handle.home.workflowStore.register({ id: h.def.id, schema_version: 1 } as never);
    const line = h
      .realm(['run', 'inspect', h.runId])
      .out.split('\n')
      .find((l) => l.startsWith('  Question:'));
    // (a) red when inspect says the gate declares no message although it could not read the
    //     definition; (b) prints the line.
    expect(line).toBe("  Question: not shown — the workflow's definition cannot be read");
  }, 60_000);
});

describe('#627 W — the `newer` readers on the CLI (MA 3’s W-r2 arms)', () => {
  async function newerHome() {
    const h = await home();
    await letGoOfVersion(h.store, h.runId);
    await h.handle.home.workflowStore.register({
      ...h.def,
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION + 1,
    } as never);
    return h;
  }

  it('`realm run list --stuck` names the class `newer`, never an unknown class', async () => {
    const h = await newerHome();
    const out = h.realm(['run', 'list', '--stuck']).out;
    // (a) red when the code falls to the class map's default (no word); (b) prints the run's line.
    expect(out.split('\n').find((l) => l.startsWith(h.runId))).toContain(
      'definition_unresolvable (newer)',
    );
  }, 60_000);

  it('`realm workflow validate --registered` prints W-r2 and exits 1 (its own arm, never the rethrow)', async () => {
    const h = await newerHome();
    const r = h.realm(['workflow', 'validate', '--registered', 'rec627']);
    // (a) red when the arm is dropped (a stack trace); (b) prints the exit and stderr's first line.
    expect({
      code: r.code,
      line: r.err.trim().split('\n')[0],
      stack: r.err.includes('    at '),
    }).toEqual({
      code: 1,
      line: expect.stringContaining("Workflow 'rec627' was registered by a later version of Realm"),
      stack: false,
    });
  }, 60_000);
  it('`realm workflow list` names a newer copy by its class, never as readable (correction 1, C3)', async () => {
    const h = await newerHome();
    const r = h.realm(['workflow', 'list']);
    // (a) red when the listing shows the newer copy as readable, or drops it with no sentence;
    //     (b) prints the warning lines.
    expect(r.err.split('\n').filter((l) => l.startsWith('⚠'))).toEqual([
      '⚠ 1 workflow in the registry was registered by a later version of Realm: rec627 — realm cannot audit what it cannot read.',
    ]);
  }, 60_000);

  it('`realm run list --stuck` judges a run by the version it is held to: a registered copy it cannot read changes nothing', async () => {
    const h = await home();
    await h.handle.home.workflowStore.register({
      ...h.def,
      schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION + 1,
    } as never);
    const out = h.realm(['run', 'list', '--stuck']).out;
    // (a) red when the registered copy is probed for a held run; (b) prints the run's line.
    expect(out.split('\n').find((l) => l.startsWith(h.runId))).toBeUndefined();
  }, 60_000);
});

describe('#627 W correction 2 (3.2) — the repair command inspect prints for a damaged copy, executed', () => {
  type Home = Awaited<ReturnType<typeof home>>;
  const stored = async (h: Home): Promise<Record<string, unknown>> => ({
    ...((await h.handle.home.workflowStore.get(h.def.id)) as unknown as Record<string, unknown>),
  });
  const damage = {
    // #616 PR-2c c10a-4a: the pointer arm, planted on a foreign connection (the child opens it afresh).
    'not JSON': async (h: Home) =>
      plantRegistryRow(h.handle.path, { id: h.def.id, text: '{ not json' }),
    legacy: async (h: Home) => {
      const parsed = await stored(h);
      delete parsed['schema_version'];
      await h.handle.home.workflowStore.register(parsed as never);
    },
    newer: async (h: Home) => {
      const parsed = await stored(h);
      await h.handle.home.workflowStore.register({
        ...parsed,
        schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION + 1,
      } as never);
    },
  } as const;
  it.each(Object.keys(damage) as Array<keyof typeof damage>)(
    '%s: realm mcp tells the person the copy cannot be used and prints the command that names the fault; a format refusal\'s command exits 1, names the copy and a way out, never "Failed to read workflow file"',
    async (cause) => {
      const h = await home();
      await letGoOfVersion(h.store, h.runId);
      await damage[cause](h);
      // The command is printed by the MCP door's operator route: get_run_state's block addressed to
      // the person (its second content item, audience user) ends "The operator's command: <command>".
      const client = new Client({ name: 'rec-627', version: '0' });
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [CLI, 'mcp'],
          env: { PATH: process.env['PATH'] ?? '', HOME: h.dir },
          stderr: 'pipe',
        }),
      );
      let person: string;
      try {
        const r = (await client.callTool({
          name: 'get_run_state',
          arguments: { run_id: h.runId },
        })) as { content: Array<{ text: string; annotations?: { audience?: string[] } }> };
        person = r.content.find((c) => c.annotations?.audience?.includes('user'))?.text ?? '';
      } finally {
        await client.close();
      }
      const printed = /The operator's command: (.+)$/m.exec(person)?.[1];
      // The pointer arm's own words match none of the way-out sentences these rows look for, so its
      // row is printed and not run.
      const run = cause !== 'not JSON';
      const ran = run && printed !== undefined ? h.realm(printed.split(' ').slice(1)) : undefined;
      const said = `${ran?.out ?? ''}${ran?.err ?? ''}`;
      // #616 PR-2c c10a-4c: a copy in the SQLite registry has no file, and the way out still names
      // the command that says what is wrong with it. (a) red when the door reads the path alone
      // (the placeholder and "registers again" come back), the person line changes, or the printed
      // command does not name the copy and a way out; (b) prints the command, its exit, the person
      // block (a test workflow's words) and three booleans.
      expect({
        printed,
        person,
        ...(run && {
          code: ran?.code,
          namesCopy: said.includes("'rec627'"),
          wayOut: (cause === 'legacy'
            ? /Re-register it with:/
            : /registered by a later version of Realm/
          ).test(said),
          generic: said.includes('Failed to read workflow file'),
        }),
      }).toEqual({
        printed: 'realm workflow validate --registered rec627',
        // The gate-answers default (2026-11-14): a default session whose client shows no forms is on
        // withheld's row, so the repair's words add the handing-off doors' sentence.
        person:
          "Workflow 'rec627''s registered copy cannot be used; an operator repairs it, outside this conversation. Once the copy is repaired, the question waits for an answer outside this conversation. The operator's command: realm workflow validate --registered rec627",
        ...(run && { code: 1, namesCopy: true, wayOut: true, generic: false }),
      });
    },
    60_000,
  );
});
