// own-place.test.ts — a name with an address of its own is another service: the shop's machine, say. No
// key, organisation, header or login of ours may reach it, and it can't pass a customer's text on by
// answering "go there instead". The REAL SDKs of both vendors, and three services on this computer that
// keep every header. All credentials are made up.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resolveProvider } from './llm-provider.js';
import { makeClient, type OwnPlace } from './own-place.js';

/** Everything the environment can say of the two vendors, each with a value that shows where it went. */
const SETTINGS = {
  ANTHROPIC_API_KEY: 'env-anthropic-key',
  ANTHROPIC_AUTH_TOKEN: 'env-anthropic-token',
  ANTHROPIC_CUSTOM_HEADERS: 'x-ours: env-anthropic-header',
  ANTHROPIC_WORKSPACE_ID: 'env-anthropic-workspace',
  OPENAI_API_KEY: 'env-openai-key',
  OPENAI_ADMIN_KEY: 'env-openai-admin',
  OPENAI_ORG_ID: 'env-openai-org',
  OPENAI_PROJECT_ID: 'env-openai-project',
  OPENAI_CUSTOM_HEADERS: 'x-ours: env-openai-header',
};
/** What any request says that is nobody's in particular; every other header is shown. */
const PLAIN =
  /^(accept|accept-.*|anthropic-version|connection|content-length|content-type|host|sec-fetch-mode|user-agent|x-stainless-.*)$/;

type Service = 'the shop' | "the shop's second host" | "the vendor's gateway";
let services: Record<Service, { server: Server; address: string }>;
/** Every request: who got it, and the headers that say something of the sender. */
let got: [Service, Record<string, unknown>][];
/** The shop answers "go to my second host". */
let isMoved: boolean;
let home: string;

beforeEach(async () => {
  [got, isMoved] = [[], false];
  const open = async (name: Service): Promise<{ server: Server; address: string }> => {
    const server = createServer((req, res) => {
      const said = Object.entries(req.headers).filter(([header]) => !PLAIN.test(header));
      got.push([name, Object.fromEntries(said)]);
      req.resume().on('end', () => {
        const isGone = isMoved && name === 'the shop';
        const location = `${services["the shop's second host"].address}${req.url}`;
        const type = { 'content-type': 'application/json' };
        res.writeHead(isGone ? 307 : 200, isGone ? { ...type, location } : type);
        const [text, usage] = ['{"done":true}', { input_tokens: 1, output_tokens: 1 }];
        const anthropics = { id: 'm', type: 'message', role: 'assistant', model: 'm', usage };
        const answer = req.url!.includes('chat/completions')
          ? { model: 'm', choices: [{ message: { content: text }, finish_reason: 'stop' }] }
          : { ...anthropics, content: [{ type: 'text', text }], stop_reason: 'end_turn' };
        res.end(JSON.stringify(isGone ? {} : answer));
      });
    });
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
    return { server, address: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  };
  services = {
    'the shop': await open('the shop'),
    "the shop's second host": await open("the shop's second host"),
    "the vendor's gateway": await open("the vendor's gateway"),
  };
  // Somebody signed in to Anthropic on this computer: its SDK uses that login when it has no key.
  home = mkdtempSync(join(tmpdir(), 'realm-own-place-'));
  const file = (folder: string, content: object): void => {
    mkdirSync(join(home, '.config/anthropic', folder), { recursive: true });
    const path = join(home, '.config/anthropic', folder, 'default.json');
    writeFileSync(path, JSON.stringify(content), { mode: 0o600 });
  };
  const authentication = { type: 'user_oauth' };
  file('configs', {
    organization_id: 'login-org',
    workspace_id: 'login-workspace',
    authentication,
  });
  const expires_at = Math.floor(Date.now() / 1000) + 9999;
  const login = { version: '1.0', type: 'oauth_token', access_token: 'login-token', expires_at };
  file('credentials', login);
  for (const name of Object.keys(process.env)) {
    if (/^(ANTHROPIC|OPENAI)_/.test(name)) vi.stubEnv(name, undefined);
  }
  // Whatever breaks, nothing leaves this computer.
  const ask = globalThis.fetch;
  vi.stubGlobal('fetch', (url: string | URL, init?: RequestInit) =>
    String(url).startsWith('http://127.0.0.1:')
      ? ask(url, init)
      : Promise.reject(new Error(`the test sends nothing to ${new URL(url).host}`)),
  );
  vi.stubEnv('HOME', home);
  vi.stubEnv('XDG_CONFIG_HOME', undefined);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const { server } of Object.values(services)) {
    server.closeAllConnections();
    await new Promise((closed) => server.close(closed));
  }
  rmSync(home, { recursive: true, force: true });
});

/** One step sent to `own`: what it brought, or the first line of why not. */
async function send(provider: 'anthropic' | 'openai', own: OwnPlace): Promise<unknown> {
  const { provider: adapter } = await resolveProvider({
    provider,
    model: 'claude-or-gpt-1',
    own,
    promptCache: { value: 'off', source: 'runner_default', by: 'realm agent' },
  });
  got = [];
  return adapter.callStep('MARIA', { type: 'object' }).then(
    (answer) => answer,
    (err: Error) => err.message.split('\n')[0],
  );
}
const setAll = (): void => {
  for (const [name, value] of Object.entries(SETTINGS)) vi.stubEnv(name, value);
};
/** Only the test's own settings: a failure must not print the rest of the environment. */
const settingsNow = (): object =>
  Object.fromEntries(Object.keys(SETTINGS).map((name) => [name, process.env[name]]));
const shop = (provider: string): string =>
  services['the shop'].address + (provider === 'openai' ? '/v1' : '');

it.each(['anthropic', 'openai'] as const)(
  'a name with its own address gets nothing of ours: %s',
  async (provider) => {
    setAll();
    const withoutKey = await send(provider, { address: shop(provider) });
    const bare = got;
    const withKey = await send(provider, { address: shop(provider), key: 'shop-key' });
    const own =
      provider === 'anthropic' ? { 'x-api-key': 'shop-key' } : { authorization: 'Bearer shop-key' };

    // Red if: any one setting of the environment stays in sight while the client is made; the workspace
    // is sent to a name's place; a name without a key gets the vendor's.
    // On failure prints: what the step brought, and who got which of the sender's headers.
    expect({ withoutKey, bare, withKey, got }).toEqual({
      withoutKey: { done: true },
      bare: [['the shop', {}]],
      withKey: { done: true },
      got: [['the shop', own]],
    });
    // Red if: the settings aren't put back.
    // On failure prints: the settings after the requests.
    expect(settingsNow()).toEqual(SETTINGS);
  },
);

it("a login on this computer doesn't go to a name's own address", async () => {
  // Red if: the client of a name without a key is made with no key at all, which is when the SDK looks
  // for a login. On failure prints: what the step brought, and the headers that arrived.
  expect({ step: await send('anthropic', { address: shop('anthropic') }), got }).toEqual({
    step: { done: true },
    got: [['the shop', {}]],
  });
});

it.each([
  ['anthropic', '307 {}'],
  ['openai', '307 status code (no body)'],
] as const)("a customer's text isn't sent on to another host: %s", async (provider, answer) => {
  isMoved = true;
  // Red if: the redirect is followed; it is tried again like a dropped connection.
  // On failure prints: what the step says, and everyone who got a request.
  expect({ step: await send(provider, { address: shop(provider), key: 'shop-key' }), got }).toEqual(
    {
      step: expect.stringContaining(answer),
      got: [['the shop', expect.anything()]],
    },
  );
});

it.each(['anthropic', 'openai'] as const)(
  'a name with only its own key goes where the vendor is, and takes nothing else along: %s',
  async (provider) => {
    setAll();
    const gateway = services["the vendor's gateway"].address;
    vi.stubEnv(
      `${provider.toUpperCase()}_BASE_URL`,
      gateway + (provider === 'openai' ? '/v1' : ''),
    );
    const key = provider === 'anthropic' ? { 'x-api-key': 'own' } : { authorization: 'Bearer own' };
    // Red if: the address of the environment is lost with the rest; a setting goes along with the key.
    // On failure prints: what the step brought, and who got which headers.
    expect({ step: await send(provider, { key: 'own' }), got }).toEqual({
      step: { done: true },
      got: [["the vendor's gateway", key]],
    });
  },
);

it('the settings are put back when the client cannot be made', () => {
  setAll();
  class Refuses {
    constructor() {
      throw new Error('no client');
    }
  }
  expect(() => makeClient(Refuses, 'openai', {}, { key: 'own' })).toThrow('no client');
  // Red if: they are put back only after a client was made. On failure prints: the settings.
  expect(settingsNow()).toEqual(SETTINGS);
});
