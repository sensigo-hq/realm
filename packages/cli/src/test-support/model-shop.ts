// model-shop.ts — a shop that says in `realm.yaml` which model its steps use: a real home, the BUILT
// `realm`, and one server that stands in for both vendors and for the shop's own machine, and keeps
// every request with what it says of its sender. All keys are made up.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sendInParts, type Halfway, type WholeMessage } from './anthropic-in-parts.js';
import { makeTempHome } from './temp-home.js';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
const DAY_MS = 24 * 60 * 60 * 1000;
/** Loaded before `realm`: the vendors' hosts are the stand-in's, nothing else leaves the computer, and a day passes at once. */
const PRELOAD = `const [ask, every] = [globalThis.fetch, globalThis.setInterval];
globalThis.fetch = (url, init) => {
  const to = String(url).replace(/^https:\\/\\/api\\.(anthropic|openai)\\.com/, process.env.STAND_IN + '/$1');
  return to.startsWith('http://127.0.0.1:') ? ask(to, init) : Promise.reject(new Error('not sent'));
};
globalThis.setInterval = (run, ms, ...more) => every(run, ms === ${DAY_MS} ? 300 : ms, ...more);
`;
/** Runs a program at a terminal of its own, and types each answer once its question shows. */
const TERMINAL = `import json, os, pty, sys
typed = json.loads(sys.argv[1]); pid, fd = pty.fork()
if pid == 0: os.execvp(sys.argv[2], sys.argv[2:])
said = b''
while True:
    try: part = os.read(fd, 65536)
    except OSError: break
    if not part: break
    said += part; sys.stdout.buffer.write(part); sys.stdout.flush()
    if typed and typed[0][0].encode() in said:
        os.write(fd, typed.pop(0)[1].encode()); said = b''
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]) & 255)
`;
export const BOTH_KEYS = { ANTHROPIC_API_KEY: 'anthropic-key', OPENAI_API_KEY: 'openai-key' };
/** What any request says that is nobody's in particular; every other header is shown. */
const PLAIN =
  /^(accept|accept-.*|anthropic-version|connection|content-length|content-type|host|sec-fetch-mode|user-agent|x-stainless-.*)$/;

export const step = (name: string, after: string, model?: string, more = ''): string =>
  `  ${name}: { description: ${name}., execution: agent, prompt: STEP ${name}` +
  `${after === '' ? '' : `, depends_on: [${after}]`}${model === undefined ? '' : `, model: '${model}'`}${more} }\n`;
/** The lines of what was said that are errors. */
export const errors = (said: string): string[] =>
  said.split('\n').filter((line) => /^Error|^Nothing/.test(line));

/** What a model answers: a text, or that it wants a tool. */
export type Answer = string | { tool: string; args: object };

/** `answer` in the shape of the interface that was asked. */
function inShapeOf(path: string, model: string, answer: Answer): object {
  const [text, call] =
    typeof answer === 'string'
      ? [answer]
      : [undefined, { name: answer.tool, arguments: JSON.stringify(answer.args) }];
  if (path.includes('chat/completions')) {
    const tool_calls = call && [{ id: 'call_1', type: 'function', function: call }];
    const message = { role: 'assistant', content: text ?? null, ...(call ? { tool_calls } : {}) };
    return { model, choices: [{ message, finish_reason: call ? 'tool_calls' : 'stop' }] };
  }
  if (path.endsWith('/responses')) {
    const said = { type: 'output_text', text, annotations: [] };
    const item = call
      ? { type: 'function_call', id: 'fc_1', call_id: 'call_1', ...call }
      : { type: 'message', id: 'msg_1', role: 'assistant', content: [said] };
    return { id: 'r', object: 'response', model, status: 'completed', output: [item] };
  }
  const usage = { input_tokens: 1, output_tokens: 1 };
  const [name, input] = typeof answer === 'string' ? [] : [answer.tool, answer.args];
  const block = call ? { type: 'tool_use', id: 'toolu_1', name, input } : { type: 'text', text };
  const stop_reason = call ? 'tool_use' : 'end_turn';
  return {
    id: 'm',
    type: 'message',
    role: 'assistant',
    model,
    usage,
    content: [block],
    stop_reason,
  };
}
/** How hard a request asks its model to think, in each vendor's own words. */
const effortOf = (body: Record<string, { effort?: string } | string | undefined>) =>
  [body['output_config'], body['reasoning']]
    .map((of) => (of as { effort?: string })?.effort)
    .find(Boolean) ?? (body['reasoning_effort'] as string | undefined);

export type ModelShop = Awaited<ReturnType<typeof makeModelShop>>;

export async function makeModelShop() {
  const h = await makeTempHome();
  // The project is this folder: `realm.yaml` is looked for up to the repository's root.
  mkdirSync(join(h.root, '.git'));
  writeFileSync(join(h.root, 'preload.mjs'), PRELOAD);
  /** Every request: `<who> <- <step or question> <model>`, with its effort, and what it says of the sender. */
  const got: [string, Record<string, unknown>][] = [];
  /** Each step's request as it came. */
  const bodies: { step: string; raw: string }[] = [];
  /** The steps whose request is refused. */
  const refuses = new Set<string>();
  /** The models that take no effort, as Anthropic says it. */
  const takeNoEffort = new Set<string>();
  /** The efforts a model takes, as Anthropic says it of each word. */
  const takes = new Map<string, readonly string[]>();
  /** What each step's model answers, one after the other; after that, that it is done. */
  const answers: Record<string, Answer[]> = {};
  /** Anthropic only: what goes wrong in the middle of each step's answers in parts, one after the other. */
  const breaks: Record<string, (Halfway | undefined)[]> = {};
  /** Anthropic only: the most a model may write, and what every answer has beside its own content. */
  const claude: { room?: number; thinking?: object; usage?: object } = {};
  const service = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += String(chunk)));
    req.on('end', () => {
      const who = req.url!.split('/')[1]!;
      const said = Object.fromEntries(
        Object.entries(req.headers).filter(([header]) => !PLAIN.test(header)),
      );
      const reply = (body: object, status = 200, more = {}): void => {
        res.writeHead(status, { 'content-type': 'application/json', ...more });
        res.end(JSON.stringify(body));
      };
      if (req.method === 'GET') {
        const id = decodeURIComponent(req.url!.split('/').at(-1)!);
        got.push([`${who} <- is there ${id}?`, said]);
        const its = takes.get(id);
        const each = its === undefined ? [] : ['low', 'medium', 'high', 'xhigh', 'max'];
        const words = each.map((word) => {
          const isTaken = its!.includes(word);
          return [word, word === 'xhigh' && !isTaken ? null : { supported: isTaken }];
        });
        const effort = { supported: !takeNoEffort.has(id), ...Object.fromEntries(words) } as object;
        const capabilities = { effort };
        const max_tokens = claude.room;
        return reply({ id, type: 'model', lifecycle: 'active', capabilities, max_tokens });
      }
      const body = JSON.parse(raw) as { model: string };
      const { model } = body;
      const itsStep = /STEP (\w+)/.exec(raw)![1]!;
      const effort = effortOf(body as object as Parameters<typeof effortOf>[0]);
      got.push([`${who} <- ${itsStep} ${model}${effort === undefined ? '' : `, ${effort}`}`, said]);
      bodies.push({ step: itsStep, raw });
      if (refuses.has(itsStep)) return reply({ error: { message: 'no' } }, 400);
      if (who === 'moved') return reply({}, 307, { location: `${address}/second/v1` });
      const broken = breaks[itsStep]?.shift();
      const [answer] = answers[itsStep] ?? [];
      // The same answer to the next request, when this one breaks.
      if (broken === undefined || broken === 'keep-alives') answers[itsStep]?.shift();
      const whole = inShapeOf(req.url!, model, answer ?? '{"done":true}');
      if (who !== 'anthropic') return reply(whole);
      const { content, usage } = whole as WholeMessage;
      const { thinking } = claude;
      const message = {
        ...(whole as WholeMessage),
        content: [...(thinking === undefined ? [] : [thinking as (typeof content)[0]]), ...content],
        usage: { ...usage, ...claude.usage },
      };
      const { stream } = body as { stream?: boolean };
      return stream === true ? sendInParts(res, message, broken) : reply(message);
    });
  });
  await new Promise<void>((ready) => service.listen(0, '127.0.0.1', ready));
  const address = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;

  /**
   * Runs the built `realm` to its end; `until` is asked at each thing it says, and can stop it. `typed`: a
   * text in its input, or at a terminal the answer to each question.
   */
  const realm = async (
    env: Record<string, string>,
    args: string[],
    until?: (said: string, stop: () => void) => void,
    cwd = h.root,
    typed?: string | [question: string, answer: string][],
  ) => {
    const preload = pathToFileURL(join(h.root, 'preload.mjs')).href;
    // `NODE_OPTIONS` itself can be what a test is about: then only the first process has the stand-in.
    const { isBare, ...given } = env;
    const start = isBare === undefined ? [CLI] : ['--import', preload, CLI];
    const isPiped = !Array.isArray(typed);
    const program = isPiped ? [] : ['python3', '-c', TERMINAL, JSON.stringify(typed)];
    const [first, ...rest] = [...program, process.execPath, ...start, ...args];
    const child = spawn(first!, rest, {
      cwd,
      env: {
        PATH: process.env['PATH'] ?? '',
        HOME: h.root,
        NO_COLOR: '1',
        REALM_OPERATOR: 'dana',
        STAND_IN: address,
        ...(isBare === undefined ? { NODE_OPTIONS: `--import ${preload}` } : {}),
        ...given,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin.on('error', () => {}).end(isPiped ? (typed ?? '') : '');
    let said = '';
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk: Buffer) => {
        said += String(chunk);
        until?.(said, () => child.kill());
      });
    const code = await new Promise((done) => child.on('close', done));
    return { code, said: said.replaceAll('\r', '') };
  };

  return {
    h,
    got,
    bodies,
    refuses,
    takeNoEffort,
    takes,
    answers,
    breaks,
    claude,
    address,
    realm,
    agent: (env: Record<string, string>, ...args: string[]) =>
      realm(env, ['agent', '--workflow', 'refund.yaml', '--llm-timeout', '20', ...args]),
    write: (top: string, ...steps: string[]): void =>
      writeFileSync(
        join(h.root, 'refund.yaml'),
        `id: refund\nname: Refund\nversion: 1\n${top}steps:\n${steps.join('')}`,
      ),
    /** Writes `realm.yaml` with these lines under `runner.models`. */
    swap: (...lines: string[]): void =>
      writeFileSync(
        join(h.root, 'realm.yaml'),
        `version: 1\nrunner:\n  models:\n${lines.map((line) => `    ${line}\n`).join('')}`,
      ),
    /** The block of a name for the shop's machine. */
    machine: (more = '', at = 'shop/v1', provider = 'openai'): string =>
      `{ provider: ${provider}, model: 'qwen3:8b', address: '${address}/${at}'${more} }`,
    close: async (): Promise<void> => {
      service.closeAllConnections();
      await new Promise((closed) => service.close(closed));
      await h.cleanup();
    },
  };
}
