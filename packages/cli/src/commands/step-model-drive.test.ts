// step-model-drive.test.ts — `realm agent` sends each step to its own model. The owner's case: most of a
// refund runs on Sonnet 5.5, the step that sorts the e-mail on Haiku, one on Sonnet 4.6. A run whose
// models can't be worked out is refused before anything is written or sent, and an open run keeps its
// models until it is moved. `realm listen` starts on the models its workflows name, and a printed
// command asks for none that the run doesn't need. The BUILT `realm` on a real home, with a stand-in for
// both model services.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { RunRecord } from '@sensigo/realm';
import { createRealmMcpServer, type RealmMcpServerOptions } from '@sensigo/realm-mcp';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { makeTempHome, runIds, type TempHome } from '../test-support/temp-home.js';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
const RUN_OF_0_51 = new URL('../corpus/0.51.0/runs/08-pr-review.realm.json', import.meta.url);
const [HAIKU, SONNET, SONNET_4_6, OPUS] = [
  'claude-haiku-5-5',
  'claude-sonnet-5-5',
  'claude-sonnet-4-6',
  'claude-opus-5-5',
];

let h: TempHome & { readonly root: string };
let service: Server;
let address: string;
/** Every request, as `<step> <model>`: a step's prompt is its name. */
let sent: string[];
/** The request, as `sent` writes it, that the service refuses, and its status: no such model, or too long. */
let failing: string | undefined;
let refusal: 404 | 413;
beforeEach(async () => {
  h = await makeTempHome();
  sent = [];
  failing = undefined;
  refusal = 404;
  service = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += String(chunk)));
    req.on('end', () => {
      const { model } = JSON.parse(raw) as { model: string };
      sent.push(`${/STEP (\w+)/.exec(raw)?.[1]} ${model}`);
      const refused = model === 'gone' || sent.at(-1) === failing;
      res.writeHead(refused ? refusal : 200, {
        'content-type': 'application/json',
      });
      const [text, usage] = ['{"done":true}', { input_tokens: 1, output_tokens: 1 }];
      const anthropics = { id: 'm', type: 'message', role: 'assistant', model, usage };
      res.end(
        JSON.stringify(
          req.url?.includes('chat/completions') === true
            ? { model, choices: [{ message: { content: text }, finish_reason: 'stop' }] }
            : { ...anthropics, content: [{ type: 'text', text }], stop_reason: 'end_turn' },
        ),
      );
    });
  });
  await new Promise<void>((ready) => service.listen(0, '127.0.0.1', ready));
  address = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
});
afterEach(async () => {
  await new Promise((closed) => service.close(closed));
  await h.cleanup();
});

/** Runs the built `realm` to its end; `until` is asked at each thing it says, and can stop it. */
async function realm(
  args: string[],
  until?: (said: string, stop: () => void) => Promise<void> | undefined,
) {
  const child = spawn(process.execPath, [CLI, ...args], {
    cwd: h.root,
    env: {
      PATH: process.env['PATH'] ?? '',
      HOME: h.root,
      NO_COLOR: '1',
      REALM_OPERATOR: 'dana',
      ANTHROPIC_API_KEY: 'fake-anthropic-0000',
      ANTHROPIC_BASE_URL: address,
      OPENAI_API_KEY: 'fake-openai-0000',
      OPENAI_BASE_URL: `${address}/v1`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let said = '';
  let meanwhile: Promise<void> | undefined;
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk: Buffer) => {
      said += String(chunk);
      meanwhile ??= until?.(said, () => child.kill())?.finally(() =>
        setTimeout(() => child.kill(), 30_000).unref(),
      );
    });
  const code = await new Promise((done) => child.on('close', done));
  await meanwhile;
  return { code, said };
}
const agent = (...args: string[]) =>
  realm(['agent', '--provider', 'anthropic', ...args, '--llm-timeout', '20']);

/** An agent step whose prompt names it, after the one before it. */
const step = (name: string, after: string, ...more: string[]): string =>
  [
    `  ${name}:\n    description: ${name}.\n    execution: agent\n    prompt: STEP ${name}`,
    ...(after === '' ? [] : [`    depends_on: [${after}]`]),
    ...more.map((line) => `    ${line}`),
  ].join('\n') + '\n';
const MANAGER = `  manager_ok:
    description: The manager decides.
    execution: auto
    depends_on: [sort]
    trust: human_confirmed
    gate: { choices: [approve, refuse], message: 'Refund?' }
`;
const defaults = (model: string): string => `defaults:\n  model: ${model}\n`;
/** Writes the workflow file \`refund.yaml\`. */
const write = (top: string, ...steps: string[]): void =>
  writeFileSync(
    join(h.root, 'refund.yaml'),
    `id: refund\nname: Refund\nversion: 1\n${top}steps:\n${steps.join('')}`,
  );
const register = async (): Promise<void> => {
  const { code, said } = await realm(['workflow', 'register', 'refund.yaml']);
  if (code !== 0) throw new Error(said);
};
/** Registers the file and begins a run of it, without a drive; the run's id. */
const begin = async (): Promise<string> => {
  await register();
  const definition = await h.home.workflowStore.get('refund');
  const made = { workflowId: 'refund', workflowVersion: 1, params: {}, definition };
  return (await h.home.runStore.create(made)).record.id;
};
const read = async (id: string): Promise<RunRecord> => (await h.home.runStore.get(id)).record;
const only = async (): Promise<string> => (await runIds(h.home.runStore))[0]!;
/** The lines of `said` that hold one of `words`. */
const lines = (said: string, ...words: string[]): string[] =>
  said.split('\n').filter((line) => words.some((word) => line.includes(word)));

it('check 1: each step is sent to its own model, and its cache is priced with that model; `--model` changes only the step that names none', async () => {
  const [sort, last] = [step('sort', '', `model: ${HAIKU}`), `model: ${SONNET_4_6}`];
  write(defaults(SONNET), sort, step('decide', 'sort'), step('write', 'decide', last));
  // Haiku is priced whole, Sonnet 5.5 without the hour, Sonnet 4.6 not at all.
  writeFileSync(
    join(h.root, 'realm.yaml'),
    'version: 1\nrunner:\n  cache:\n    economics: prices.json\n',
  );
  const rates = { input: 3, output: 15, cache_read: 0.3, cache_write_5m: 3.75 };
  const priced = (more: object) => ({ prices: [{ per_million_tokens: { ...rates, ...more } }] });
  const models = { [HAIKU!]: priced({ cache_write_1h: 6 }), [SONNET!]: priced({}) };
  writeFileSync(
    join(h.root, 'prices.json'),
    JSON.stringify({ version: 1, currency: 'USD', models }),
  );

  const first = await agent('--workflow', 'refund.yaml');
  // (1) red when one adapter serves all; (2) prints the requests and the line.
  expect({ sent, said: lines(first.said, 'Models:', 'Error') }).toEqual({
    sent: [`sort ${HAIKU}`, `decide ${SONNET}`, `write ${SONNET_4_6}`],
    said: [`Models: ${HAIKU} (sort), ${SONNET} (decide), ${SONNET_4_6} (write)`],
  });
  const run = (await runIds(h.home.runStore))[0]!;
  sent = [];
  // Now each step has an earlier request, so its choice reads a price.
  await agent('--workflow', 'refund.yaml');
  const second = (await runIds(h.home.runStore)).find((id) => id !== run)!;
  const pricedFrom = Object.fromEntries(
    (await read(second)).evidence.map((entry) => {
      const auto = entry.diagnostics?.cache?.requests?.[0]?.cache_auto;
      return [entry.step_id, auto !== undefined && 'prices' in auto ? auto.prices : auto];
    }),
  );
  // (1) red when one model prices all; (2) prints where each step's prices came from.
  expect(pricedFrom).toEqual({
    sort: { from: 'economics' },
    decide: { from: 'economics', excluded: ['long'], missing: ['cache_write_1h'] },
    write: { from: 'none', cause: 'model_unknown' },
  });
  sent = [];
  await agent('--workflow', 'refund.yaml', '--model', OPUS!);
  // (1) red when `--model` changes a step that names its own; (2) prints the requests.
  expect(sent).toEqual([`sort ${HAIKU}`, `decide ${OPUS}`, `write ${SONNET_4_6}`]);
}, 120_000);

const TOOLS = 'mcp_servers: [{ id: s, transport: stdio, command: node }]\n';
const SERVICE = ['--provider', 'openai', '--base-url', 'http://127.0.0.1:9/v1'];
const elsewhere = (what: string, model: string, other: string): string =>
  `${what} asks for OpenAI itself (model ${model}), but --base-url sends this run to another service. ${other}, or start the run without --base-url.`;
const LISTS =
  '--model is required: realm has no default model. Name an Anthropic model; Anthropic lists them at https://platform.claude.com/docs/en/models/overview.';
it.each<[string, string, string[], string[], string[]]>([
  [
    'a step without any model',
    '',
    [step('sort', '', `model: ${HAIKU}`), step('decide', 'sort')],
    [],
    [
      `Step 'decide' names no model. ${LISTS} Or name one in the workflow: 'defaults:' with 'model:' under it.`,
    ],
  ],
  [
    'the other vendor',
    defaults(SONNET!),
    [step('sort', '', 'model: openai:gpt-6.2')],
    [],
    [
      "Step 'sort' asks for OpenAI (model 'openai:gpt-6.2'), and this run sends data only to Anthropic. To allow OpenAI too, start it with --allow-vendor openai, or write 'vendors: [anthropic, openai]' under 'runner' in realm.yaml for every run. Or give the step a model of Anthropic.",
    ],
  ],
  [
    'two models that go to OpenAI itself, on a run sent to another service',
    defaults('openai:gpt-6.2'),
    [step('sort', '', 'model: o1-mini'), step('decide', 'sort')],
    SERVICE,
    [
      elsewhere("Step 'sort'", "'o1-mini' always goes to OpenAI", 'Name another model'),
      elsewhere("'defaults.model'", "'openai:gpt-6.2'", 'Write the model as that service names it'),
    ],
  ],
  [
    'tools on a model that can call none',
    TOOLS,
    [
      step('sort', '', 'model: o1'),
      step('decide', 'sort', 'model: o1', "tools: ['s:look_up']", 'input_schema: { type: object }'),
    ],
    ['--provider', 'openai'],
    ["Step 'decide' uses tools, and its model 'o1' can't call tools. Give the step another model."],
  ],
])(
  'check 2: refused before anything is written: %s',
  async (_, top, steps, flags, why) => {
    write(top, ...steps);
    const start = await agent('--workflow', 'refund.yaml', '--register', ...flags);
    const closing = 'Nothing was started.';
    // (1) red when the refusal is left out, or comes after the run or the copy is made; (2) prints what
    //     was said, sent and written.
    expect({
      code: start.code,
      said: start.said.trim().split('\n'),
      sent,
      runs: await runIds(h.home.runStore),
      registered: await h.home.workflowStore.get('refund').catch(() => 'no copy'),
    }).toEqual({
      code: 1,
      said:
        why.length === 1
          ? [`Error: ${why[0]} ${closing}`]
          : [...why.map((w) => `Error: ${w}`), closing],
      sent: [],
      runs: [],
      registered: 'no copy',
    });

    const id = await begin();
    const before = await read(id);
    await agent('--run-id', id, ...flags);
    const { drive_failures: marks, version, updated_at: _at, ...after } = await read(id);
    const { version: was, updated_at: _was, ...as } = before;
    // (1) red when the refusal writes more than its mark, or no mark; (2) prints the run and the mark.
    expect({
      after,
      version,
      marks: marks?.entries.map((mark) => [mark.error_class, mark.message]),
    }).toEqual({
      after: as,
      version: was + 1,
      // An existing run keeps its version, so the workflow file is no way on for it.
      marks: [['startup_failure', why.join('\n').replace(/ Or name one in the workflow.*/, '')]],
    });

    // One that ended because its code didn't load: attaching to it opens it again.
    const ended = { terminal_state: true, sealed_by: { arm: 'extensions_load_failure' } } as const;
    await h.home.runStore.update({ ...(await read(id)), ...ended });
    const closed = await read(id);
    await agent('--run-id', id, ...flags);
    // (1) red when the check comes after the attach; (2) prints what changed on the run.
    expect(await read(id)).toEqual(closed);
  },
  120_000,
);

it('check 3: a finished step whose model would be refused now does not stop the run', async () => {
  write('', step('sort', '', 'model: openai:gpt-6.2'), step('decide', 'sort'));
  // The drive is cut after `sort`: the service has no such model for `decide`.
  await agent('--workflow', 'refund.yaml', '--register', '--provider', 'openai', '--model', 'gone');
  const run = await only();
  const { code, said } = await agent('--run-id', run, '--model', SONNET!);
  // (1) red when every step is looked at; (2) prints the code, the requests and the lines.
  expect({ code, sent, said: lines(said, 'Models:', 'Error') }).toEqual({
    code: 0,
    sent: ['sort gpt-6.2', 'decide gone', `decide ${SONNET}`],
    said: [`Models: ${SONNET} (decide)`],
  });
}, 60_000);

it('check 4: an open run keeps its models until it is moved; a drive that waited all along goes on with the new ones', async () => {
  const sort = step('sort', '', `model: ${SONNET_4_6}`);
  write(defaults(SONNET!), sort, step('decide', 'sort'));
  const open = await begin();
  write(defaults(HAIKU!), sort, step('decide', 'sort'));
  await register();
  await agent('--run-id', open);
  // (1) red when the run takes the newest version's default; (2) prints the requests.
  expect(sent).toEqual([`sort ${SONNET_4_6}`, `decide ${SONNET}`]);

  // Another run waits for the manager, its drive with it, and is moved meanwhile.
  sent = [];
  const steps = [sort, MANAGER, step('decide', 'manager_ok')];
  write(defaults(SONNET!), ...steps);
  /** What the move of Maria's run says of its models. */
  let moved: string[] = [];
  const moveAndApprove = async (id: string): Promise<void> => {
    write(defaults(HAIKU!), ...steps);
    await register();
    moved = lines((await realm(['run', 'move', id, '--force'])).said, 'another model', 'the same');
    const gate = (await read(id)).pending_gate!.gate_id;
    await realm(['run', 'respond', id, '--gate', gate, '--choice', 'approve']);
  };
  const waited = await realm(
    ['agent', '--provider', 'anthropic', '--workflow', 'refund.yaml', '--register'],
    (said) =>
      said.includes('Waiting for approval')
        ? runIds(h.home.runStore).then((ids) => moveAndApprove(ids.find((id) => id !== open)!))
        : undefined,
  );
  // (1) red when `defaults` is not compared, or the waiting drive keeps its adapters; (2) prints the
  //     move's line, the requests and the code.
  expect({ code: waited.code, moved, sent }).toEqual({
    code: 0,
    moved: [`  Asks for another model: decide (${SONNET} → ${HAIKU})`],
    sent: [`sort ${SONNET_4_6}`, `decide ${HAIKU}`],
  });
}, 120_000);

/** A run's state as a server over this home's stores shows it, its steps included. */
async function stateOf(id: string, options: Partial<RealmMcpServerOptions> = {}): Promise<State> {
  const server = createRealmMcpServer({ ...h.home, ...options });
  const [ours, its] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'step-model-drive', version: '0' });
  await Promise.all([server.connect(its), client.connect(ours)]);
  await client.listTools();
  const asked = { name: 'get_run_state', arguments: { run_id: id, include_steps: true } };
  const { structuredContent } = await client.callTool(asked);
  await client.close();
  return structuredContent as State;
}
type Attempts = { attempts: { status: string; model_choice?: unknown }[] };
interface State {
  steps: Record<string, Attempts>;
  drive_failures?: { entries: { model_choice?: unknown }[] };
}
const choices = (state: State): Record<string, unknown[]> =>
  Object.fromEntries(
    Object.entries(state.steps).map(([name, { attempts }]) => [
      name,
      attempts.map((attempt) => attempt.model_choice),
    ]),
  );
/** What `inspect` says of a run's models: the asked one, and the one each cost names. */
const models = async (id: string): Promise<string[]> =>
  (await realm(['run', 'inspect', id])).said
    .split('\n')
    .flatMap((line) => /^ *(Model: .*)|(model claude\S+)/.exec(line)?.slice(1) ?? [])
    .filter((found) => found !== undefined);
const chosen = (model: string | undefined, source: string, wrote?: string) => ({
  model,
  vendor: 'anthropic',
  source,
  ...(wrote !== undefined ? { wrote } : {}),
});

it('the record, check 1: each step says which model it was sent to and why that one, beside what it cost', async () => {
  const sort = step('sort', '', `model: anthropic:${HAIKU}`);
  write(defaults(SONNET!), sort, step('write', 'sort'), step('decide', 'write'));
  // The service refuses `decide`; she goes on with another model.
  failing = `decide ${SONNET}`;
  await agent('--workflow', 'refund.yaml', '--register');
  const run = await only();
  await agent('--run-id', run, '--model', OPUS!);
  // (1) red when the source is dropped, or one model is written for all; (2) prints the lines.
  expect(await models(run)).toEqual([
    `Model: ${SONNET} (the workflow's default)`,
    `Model: ${HAIKU} (the step's own)`,
    `model ${HAIKU}`,
    `Model: ${SONNET} (the workflow's default)`,
    `model ${SONNET}`,
    `Model: ${OPUS} (given with --model)`,
    `model ${OPUS}`,
  ]);
  // (1) as above; (2) prints each step's choice.
  expect(choices(await stateOf(run))).toEqual({
    sort: [{ choice: chosen(HAIKU, 'step', `anthropic:${HAIKU}`) }],
    write: [{ choice: chosen(SONNET, 'workflow_default') }],
    decide: [{ choice: chosen(OPUS, 'run') }],
  });
}, 60_000);

it('the record, check 2: when the model fails, the failed drive names it, or the failed try does and the default answer after it does not', async () => {
  const own = `model: ${HAIKU}`;
  failing = `sort ${HAIKU}`;
  write('', step('sort', '', own));
  await agent('--workflow', 'refund.yaml', '--register');
  const failed = await only();
  // (1) red when only a finished step has it; (2) prints the lines and the failed drive's choice.
  expect({
    said: await models(failed),
    kept: (await stateOf(failed)).drive_failures?.entries.map((entry) => entry.model_choice),
  }).toEqual({
    said: [`Model: ${HAIKU} (the step's own)`],
    kept: [chosen(HAIKU, 'step', HAIKU)],
  });

  // A request the service refuses as too long fails the step, which then takes its default answer.
  refusal = 413;
  const answer = 'validation_exhaustion: { default_output: { kind: other } }';
  const schema = 'output_schema: { type: object }';
  write('', step('sort', '', own, schema, answer, 'on_model_failure: default'));
  await agent('--workflow', 'refund.yaml', '--register');
  const run = (await runIds(h.home.runStore)).find((id) => id !== failed)!;
  const state = await stateOf(run);
  // (1) red when the default answer claims a model; (2) prints the lines and each try.
  expect({
    said: await models(run),
    tries: state.steps['sort']!.attempts.length,
    ...choices(state),
  }).toEqual({
    said: [`Model: ${HAIKU} (the step's own)`],
    tries: 2,
    sort: [{ choice: chosen(HAIKU, 'step', HAIKU) }, undefined],
  });
}, 60_000);

it('the record, check 3: an entry that does not say reads why, and a caller who may not see values reads the source and the vendor only', async () => {
  // A run Realm 0.51.0 wrote, and two copies of its agent step's entry with the field put in.
  const { run } = JSON.parse(readFileSync(RUN_OF_0_51, 'utf8')) as { run: RunRecord };
  const old = run.evidence.find((entry) => entry.step_id === 'write_review')!;
  const with_ = (model_choice: unknown) => ({ ...old, model_choice }) as typeof old;
  const said = chosen(HAIKU, 'step', `anthropic:${HAIKU}`);
  const evidence = [old, with_({ ...said, source: 5 }), with_(said)];
  await (h.home.runStore as unknown as { save(r: RunRecord): Promise<void> }).save({
    ...run,
    evidence,
  });
  const watcher = { limits: { caller: 'dash', watch: true } } as const;
  const hidden = `‹string, ${HAIKU!.length} characters›`;
  // (1) red when the reader guesses, or a table row is missing; (2) prints what each caller reads.
  expect({
    shown: choices(await stateOf(run.id))['write_review'],
    toAWatcher: choices(await stateOf(run.id, watcher))['write_review'],
  }).toEqual({
    shown: [{ absent_cause: 'not_recorded' }, { absent_cause: 'unreadable' }, { choice: said }],
    toAWatcher: [
      { absent_cause: 'not_recorded' },
      { absent_cause: 'unreadable' },
      { choice: { ...said, model: hidden, wrote: `‹string, ${said.wrote!.length} characters›` } },
    ],
  });
}, 60_000);

const WEBHOOK = 'trigger: { type: webhook, path: /refund, auth: { mode: none } }\n';
/** Runs the built `realm listen` on the refund workflow, and stops it when it has answered `mail`. */
const listen = (flags: string[], mail: (address: string) => Promise<void>) =>
  realm(['listen', 'refund.yaml', '--port', '0', ...flags], (said, stop) => {
    const at = /realm listen on (\S+) /.exec(said)?.[1];
    return at === undefined ? undefined : mail(`http://${at}/refund`).finally(stop);
  });

it('listen, check 1: started without `--model`, each step of a run goes to the model the workflow names; beside it, a workflow that asks no model', async () => {
  write(WEBHOOK + defaults(SONNET!), step('sort', '', `model: ${HAIKU}`), step('decide', 'sort'));
  const audit = 'id: audit\nname: Audit\nversion: 1\n' + WEBHOOK.replace('/refund', '/audit');
  const question = MANAGER.replace('    depends_on: [sort]\n', '');
  writeFileSync(join(h.root, 'audit.yaml'), `${audit}steps:\n${question}`);
  const { said } = await listen(['audit.yaml', '--provider', 'anthropic'], async (at) => {
    const start = async (path: string): Promise<string> => {
      const headers = { 'content-type': 'application/json' };
      const answer = await fetch(new URL(path, at), { method: 'POST', headers, body: '{}' });
      return ((await answer.json()) as { run_id: string }).run_id;
    };
    const until = (check: () => Promise<void>) => vi.waitFor(check, 30_000);
    const ended = async (id: string) => expect((await read(id)).terminal_state).toBe(true);
    const refund = await start('/refund');
    await until(() => ended(refund));
    const asked = await start('/audit');
    // Its drive asks the question, so it started without a model.
    await until(async () => expect((await read(asked)).pending_gate).toBeDefined());
    const gate = (await read(asked)).pending_gate!.gate_id;
    await realm(['run', 'respond', asked, '--gate', gate, '--choice', 'approve']);
    await until(() => ended(asked));
  });
  // (1) red when listen demands `--model` or passes one, or an agent demands it where no step asks a
  //     model; (2) prints what was sent and said.
  expect(sent, said).toEqual([`sort ${HAIKU}`, `decide ${SONNET}`]);
}, 120_000);

it.each([
  [
    'a step without a model',
    [step('sort', '', `model: ${HAIKU}`), step('decide', 'sort')],
    `Step 'decide' of 'refund' names no model. --model is required: realm has no default model, and realm listen starts realm agent --provider anthropic for every run. Name an Anthropic model; Anthropic lists them at https://platform.claude.com/docs/en/models/overview. Or name one in the workflow: 'defaults:' with 'model:' under it.`,
  ],
  [
    'a step of the other vendor',
    [step('sort', '', 'model: openai:gpt-6.2')],
    `workflow 'refund': Step 'sort' asks for OpenAI (model 'openai:gpt-6.2'), and this run sends data only to Anthropic. To allow both, write 'vendors: [anthropic, openai]' under 'runner' in realm.yaml. Or start the run with --provider openai, or give the step a model of Anthropic.`,
  ],
])(
  'listen, check 2: refused at its start, with nothing registered: %s',
  async (_, steps, why) => {
    write(WEBHOOK, ...steps);
    const { code, said } = await listen(['--provider', 'anthropic'], () => Promise.resolve());
    const registered = await h.home.workflowStore.get('refund').catch(() => 'no copy');
    // (1) red when the check comes after the registration, or is left to the first webhook; (2) prints
    //     the code, what was said and the copy.
    expect({ code, said, registered }).toEqual({
      code: 1,
      said: `Error: ${why} Nothing was started.\n`,
      registered: 'no copy',
    });
  },
  60_000,
);

it('listen, check 3: the printed command asks for a model only when a step still to come has none, by the version the run is held to', async () => {
  const command = async (id: string): Promise<string | undefined> =>
    /drive it with realm (agent .*)/.exec((await realm(['run', 'inspect', id])).said)?.[1];
  // `sort` is done, on the model given at the start; `decide` names its own and is still to come.
  write('', step('sort', ''), step('decide', 'sort', `model: ${SONNET}`));
  failing = `decide ${SONNET}`;
  await agent('--workflow', 'refund.yaml', '--register', '--model', HAIKU!);
  const run = await only();
  // The newest version names no model, the one before it a default.
  write(defaults(SONNET!), step('sort', ''), step('decide', 'sort'));
  const byDefault = await begin();
  write('', step('sort', ''), step('decide', 'sort'));
  const unnamed = await begin();
  // A run held to a version that this store doesn't have, where the newest one names a model again.
  write(defaults(SONNET!), step('sort', ''), step('decide', 'sort'));
  const unread = await begin();
  const record = await read(unread);
  await h.home.runStore.update({
    ...record,
    definition: { ...record.definition!, hash: 'f'.repeat(64) },
  });
  const printed = await command(run);
  // (1) red when the newest version is read, a finished step counts, or a default doesn't; (2) prints
  //     the commands.
  expect([
    printed,
    await command(byDefault),
    await command(unnamed),
    await command(unread),
  ]).toEqual([
    `agent --run-id ${run} --provider <provider>`,
    `agent --run-id ${byDefault} --provider <provider>`,
    `agent --run-id ${unnamed} --provider <provider> --model <model>`,
    `agent --run-id ${unread} --provider <provider> --model <model>`,
  ]);

  [sent, failing] = [[], undefined];
  const { code } = await realm(printed!.replace('<provider>', 'anthropic').split(' '));
  // (1) red when that command does not go on by itself; (2) prints the code and the requests.
  expect({ code, sent }).toEqual({ code: 0, sent: [`decide ${SONNET}`] });
}, 60_000);

it('validate, check 1: each step is judged by its own model and its minimum, and named beside no step on another model', async () => {
  // One prompt for the three: long enough for Sonnet, too short for Haiku.
  const long = 'x'.repeat(6500);
  const steps = [step('sort', '', `model: ${HAIKU}`), step('check', 'sort'), step('write', 'sort')];
  write(defaults(SONNET!), ...steps.map((text) => text.replace(/STEP \w+/, long)));
  writeFileSync(join(h.root, 'package.json'), '{}');
  writeFileSync(
    join(h.root, 'realm.yaml'),
    'version: 1\nrunner:\n  cache:\n    economics: prices.json\n',
  );
  const prices = [{ per_million_tokens: { input: 3, output: 15 } }];
  const minimum = (min_cacheable_tokens: number) => ({ min_cacheable_tokens, prices });
  const models = { [HAIKU!]: minimum(4096), [SONNET!]: minimum(1024) };
  const file = { version: 1, currency: 'USD', models };
  writeFileSync(join(h.root, 'prices.json'), JSON.stringify(file));
  const { said } = await realm(['workflow', 'validate', 'refund.yaml', '--provider', 'anthropic']);
  const verdicts = lines(said, 'cache: ').map((line) => line.replace(/— .* \(estimate\)[^—]*/, ''));
  const above = `above the floor for ${SONNET} (1,024, your economics file): long enough to cache when the drive asks for caching — shares its whole fixed part with`;
  // (1) red when one model judges all, or steps on two models are said to share; (2) prints the lines.
  expect(verdicts).toEqual([
    `cache: sort — below the floor for ${HAIKU} (4,096, your economics file): this step cannot cache on it`,
    `cache: check — ${above} write`,
    `cache: write — ${above} check`,
  ]);
}, 60_000);

/** Writes a provider module that notes the model it is given; `says` is in its capabilities. */
const writeModule = (says: string): void => {
  const base = new URL('../../dist/agent/providers/llm-provider.js', import.meta.url).href;
  writeFileSync(
    join(h.root, 'own.mjs'),
    `import { appendFileSync } from 'node:fs';
import { ToolCapableLlmProvider } from '${base}';
const told = (prompt, { model }) => {
  appendFileSync('told.log', /STEP (\\w+)/.exec(prompt)[1] + ' ' + model + '\\n');
  return { done: true };
};
export default new (class extends ToolCapableLlmProvider {
  capabilities() { return { jsonMode: false${says} }; }
  async callStep(prompt, schema, profile, opts) { return told(prompt, opts); }
  async callStepWithTools(prompt, tools, call, opts) { return { output: told(prompt, opts), toolCalls: [] }; }
})();
`,
  );
};
/** What the module was told, as \`<step> <model>\`. */
const told = (): string[] => readFileSync(join(h.root, 'told.log'), 'utf8').trim().split('\n');
const byModule = () =>
  realm(['agent', '--provider-module', 'own.mjs', '--workflow', 'refund.yaml', '--register']);

it("a provider module, check 2: one that says `stepModel: true` is given each step's model, also with tools, and the record says so", async () => {
  writeModule(', stepModel: true');
  const from = (path: string): string => import.meta.resolve(`@modelcontextprotocol/sdk/${path}`);
  writeFileSync(
    join(h.root, 'shop.mjs'),
    `import { McpServer } from '${from('server/mcp.js')}';
import { StdioServerTransport } from '${from('server/stdio.js')}';
const shop = new McpServer({ name: 'shop', version: '1' });
shop.tool('look_up', async () => ({ content: [] }));
await shop.connect(new StdioServerTransport());
`,
  );
  const answer =
    'input_schema: { type: object, properties: { done: { type: boolean } }, required: [done], additionalProperties: false }';
  write(
    'mcp_servers: [{ id: shop, transport: stdio, command: node, args: [shop.mjs] }]\n',
    step('sort', '', `model: ${HAIKU}`),
    step('find', 'sort', `model: ${OPUS}`, "tools: ['shop:look_up']", answer),
    step('check', 'find', `model: ${SONNET}`, 'structured_output: strict', answer),
    step('write', 'check'),
  );
  const { code, said } = await byModule();
  const run = await only();
  // (1) red when one of the three calls lacks the model, the base class drops it, or the record keeps
  //     none; (2) prints the start line, what the module was told, and what the record says.
  expect(
    {
      code,
      start: lines(said, 'Models:'),
      told: told(),
      inspect: await models(run),
      sort: choices(await stateOf(run))['sort'],
    },
    said,
  ).toEqual({
    code: 0,
    start: [`Models: ${HAIKU} (sort), ${OPUS} (find), ${SONNET} (check), the module's own (write)`],
    told: [`sort ${HAIKU}`, `find ${OPUS}`, `check ${SONNET}`, 'write undefined'],
    inspect: [HAIKU, OPUS, SONNET].map((model) => `Model: ${model} (the step's own)`),
    sort: [{ choice: { ...chosen(HAIKU, 'step', HAIKU), vendor: 'module:own.mjs' } }],
  });
}, 60_000);

it.each([
  [
    'two models: refused',
    [step('sort', '', `model: ${HAIKU}`), step('write', 'sort')],
    `Error: The steps ask for different models (sort: ${HAIKU}, write: no model), and the provider module 'own.mjs' doesn't say that it uses them. Return 'stepModel: true' from its capabilities() and use the 'model' it is given, or start the run without --provider-module. Nothing was started.`,
    0,
  ],
  [
    'one model for all: it runs, and Realm says that it may be another',
    [step('sort', '', `model: ${HAIKU}`), step('write', 'sort', `model: ${HAIKU}`)],
    `⚠ The workflow asks for the model ${HAIKU}. The provider module 'own.mjs' doesn't say that it uses it, so the steps can run on another one.`,
    1,
  ],
  [
    'a model with its vendor: refused',
    [step('sort', '', 'model: openai:gpt-6.2')],
    `Error: Step 'sort' asks for OpenAI (model 'openai:gpt-6.2'), and this run sends everything to the provider module 'own.mjs'. Write the model as the module names it, or start the run without --provider-module. Nothing was started.`,
    0,
  ],
])(
  "a provider module, check 3: one that doesn't say so. %s",
  async (_, steps, why, runs) => {
    writeModule('');
    write('', ...steps);
    const { code, said } = await byModule();
    // (1) red when it goes on without a word, or refuses after the run is made; (2) prints what was said.
    expect(
      { code, said: lines(said, 'Error', '⚠'), runs: (await runIds(h.home.runStore)).length },
      said,
    ).toEqual({ code: 1 - runs, said: [why], runs });
  },
  60_000,
);
