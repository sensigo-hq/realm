// #828 unit 3c, check 3 (the Slack case): a question answered in Slack ends the run and a replaced
// cleanup step runs. The waiting `realm agent` prints its line, and nothing posted to Slack holds it.
// Slack is the test copy the suite uses (the stubbed `fetch`; a reply reaches the notifier through the
// captured event callback). Each assertion names (1) the change that turns it red and (2) prints what
// it saw.
import { mkdtempSync, rmSync, symlinkSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadWorkflowFromFile } from '@sensigo/realm';
import { createSlackGateHandler } from './slack-gate-notifier.js';
import { startSlackGateServer } from './slack-gate-server.js';
import { runAgent } from '../run-agent.js';
import { LlmProvider } from '../providers/llm-provider.js';
import { slackResponse } from '../test-support/slack-response.js';
import { makeTempHome, type TempHome } from '../../test-support/temp-home.js';
import { loadProjectExtensions } from '../../extensions/load-project-extensions.js';

vi.mock('./slack-gate-server.js', () => ({
  startSlackGateServer: vi.fn().mockReturnValue({ close: vi.fn() }),
}));
vi.mock('./slack-socket-client.js', () => ({
  connectSocketMode: vi.fn().mockReturnValue({ close: vi.fn() }),
}));

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../../..');
const THREAD = '1234567890.000';

const WORKFLOW = `id: u3c-slack
name: u3c-slack
version: 1
steps:
  approve:
    description: A person decides.
    execution: auto
    trust: human_confirmed
    gate:
      choices: [ship, hold]
  fin:
    description: Clean up.
    execution: finalizer
    handler: check_quotes
    on_outcome: always
`;
const MODULE = `export default { handlers: {
  check_quotes: { id: 'check_quotes', execute: async () => ({ data: { all_found: true } }) },
} };
`;

describe('#828 unit 3c — a Slack answer: the drive prints the line, the thread never has it', () => {
  let h: TempHome & { readonly root: string };
  let dir: string;
  let fetchSpy: ReturnType<typeof vi.fn>;
  let lines: string[];
  let savedHome: string | undefined;

  beforeEach(async () => {
    h = await makeTempHome();
    savedHome = process.env['HOME'];
    process.env['HOME'] = h.root;
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'realm-828-u3c-slack-')));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
    symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'));
    mkdirSync(join(dir, 'ext'));
    writeFileSync(join(dir, 'ext', 'cq.mjs'), MODULE);
    writeFileSync(join(dir, 'workflow.yaml'), WORKFLOW);
    fetchSpy = vi.fn().mockResolvedValue(slackResponse({ json: { ok: true, ts: THREAD } }));
    vi.stubGlobal('fetch', fetchSpy);
    lines = [];
    const say = (arg: unknown): void => void lines.push(String(arg));
    vi.spyOn(console, 'log').mockImplementation(say);
    vi.spyOn(console, 'warn').mockImplementation(say);
    vi.spyOn(console, 'error').mockImplementation(say);
  });

  afterEach(async () => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (savedHome === undefined) delete process.env['HOME'];
    else process.env['HOME'] = savedHome;
    await h.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  it('check 3: Alice answers in Slack and the cleanup runs — one line on the terminal, none in the thread', async () => {
    const definition = await loadWorkflowFromFile(join(dir, 'workflow.yaml'));
    await h.home.workflowStore.register(definition);
    const { registry } = await loadProjectExtensions(definition, {
      overrideModule: join(dir, 'ext', 'cq.mjs'),
    });
    vi.mocked(startSlackGateServer).mockImplementationOnce((o) => {
      setTimeout(
        () =>
          o.onEvent({
            event_id: 'E1',
            thread_ts: THREAD,
            user: 'U0ALICE',
            text: 'ship',
            ts: '1.1',
            team: 'T1',
          }),
        50,
      );
      return { close: vi.fn() };
    });
    const provider = new (class extends LlmProvider {
      callStep = vi.fn();
    })();
    const store = h.home.runStore;
    const result = await runAgent(
      {
        store,
        workflowStore: h.home.workflowStore,
        provider,
        registry,
        gateHandler: createSlackGateHandler({
          botToken: 'xoxb-test',
          channelId: 'C123',
          signingSecret: 'secret',
          definition,
          store,
          provider,
          registry,
          pollIntervalMs: 20,
        }),
      },
      { workflowPath: join(dir, 'workflow.yaml'), params: {} },
    );
    const posted = fetchSpy.mock.calls.map(([, init]) =>
      String((init as { body?: string } | undefined)?.body ?? ''),
    );
    // (1) red when the drive has no reader (no line), or the notifier posts it; (2) prints the
    //     terminal and what was posted.
    expect(
      {
        result,
        line: lines.filter((l) => l.includes(' was served by ')).map((l) => l.split(',')[0]),
        posts: posted.length > 0,
        inThread: posted.filter((b) => b.includes('was served by')),
      },
      `${lines.join('\n')}\n${posted.join('\n')}`,
    ).toEqual({
      result: 'completed',
      line: [expect.stringContaining("⚠ Step 'fin' was served by the module ")],
      posts: true,
      inThread: [],
    });
  });
});
