// model-shop.ts — a shop that says in `realm.yaml` which model its steps use: a real home, the BUILT
// `realm`, and one server that stands in for both vendors and for the shop's own machine, and keeps
// every request with what it says of its sender. All keys are made up.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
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
export const BOTH_KEYS = { ANTHROPIC_API_KEY: 'anthropic-key', OPENAI_API_KEY: 'openai-key' };
/** What any request says that is nobody's in particular; every other header is shown. */
const PLAIN =
  /^(accept|accept-.*|anthropic-version|connection|content-length|content-type|host|sec-fetch-mode|user-agent|x-stainless-.*)$/;

export const step = (name: string, after: string, model?: string): string =>
  `  ${name}: { description: ${name}., execution: agent, prompt: STEP ${name}` +
  `${after === '' ? '' : `, depends_on: [${after}]`}${model === undefined ? '' : `, model: '${model}'`} }\n`;
/** The lines of what was said that are errors. */
export const errors = (said: string): string[] =>
  said.split('\n').filter((line) => /^Error|^Nothing/.test(line));

export type ModelShop = Awaited<ReturnType<typeof makeModelShop>>;

export async function makeModelShop() {
  const h = await makeTempHome();
  // The project is this folder: `realm.yaml` is looked for up to the repository's root.
  mkdirSync(join(h.root, '.git'));
  writeFileSync(join(h.root, 'preload.mjs'), PRELOAD);
  /** Every request: `<who> <- <step or question> <model>`, and what it says of the sender. */
  const got: [string, Record<string, unknown>][] = [];
  /** The steps whose request is refused. */
  const refuses = new Set<string>();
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
        return reply({ id, type: 'model', lifecycle: 'active' });
      }
      const { model } = JSON.parse(raw) as { model: string };
      const itsStep = /STEP (\w+)/.exec(raw)![1]!;
      got.push([`${who} <- ${itsStep} ${model}`, said]);
      if (refuses.has(itsStep)) return reply({ error: { message: 'no' } }, 400);
      if (who === 'moved') return reply({}, 307, { location: `${address}/second/v1` });
      const [text, usage] = ['{"done":true}', { input_tokens: 1, output_tokens: 1 }];
      const anthropics = { id: 'm', type: 'message', role: 'assistant', model, usage };
      return reply(
        req.url!.includes('chat/completions')
          ? { model, choices: [{ message: { content: text }, finish_reason: 'stop' }] }
          : { ...anthropics, content: [{ type: 'text', text }], stop_reason: 'end_turn' },
      );
    });
  });
  await new Promise<void>((ready) => service.listen(0, '127.0.0.1', ready));
  const address = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;

  /** Runs the built `realm` to its end; `until` is asked at each thing it says, and can stop it. */
  const realm = async (
    env: Record<string, string>,
    args: string[],
    until?: (said: string, stop: () => void) => void,
  ) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: h.root,
      env: {
        PATH: process.env['PATH'] ?? '',
        HOME: h.root,
        NO_COLOR: '1',
        REALM_OPERATOR: 'dana',
        STAND_IN: address,
        NODE_OPTIONS: `--import ${pathToFileURL(join(h.root, 'preload.mjs')).href}`,
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let said = '';
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk: Buffer) => {
        said += String(chunk);
        until?.(said, () => child.kill());
      });
    const code = await new Promise((done) => child.on('close', done));
    return { code, said };
  };

  return {
    h,
    got,
    refuses,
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
