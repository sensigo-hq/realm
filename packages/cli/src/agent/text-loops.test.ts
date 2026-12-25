// text-loops.test.ts — text loops: `{% for %}`, its list filters and `{% if %}` through a real run of the built `realm agent`,
// with a stand-in for the AI (a `--provider-module` that answers each agent step and keeps every
// prompt it was sent). A gate is read while `realm agent` waits at it; the process is then ended.
// Fake texts and fake secrets only: every assertion prints them.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { PendingGate } from '@sensigo/realm';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
const PROVIDERS = new URL('../../dist/agent/index.js', import.meta.url).href;
const SECRET = 'zq-loop-secret-4471';
const ENV_VALUE = 'env-only-value-9911';

const PROVIDER = `import { appendFileSync, readFileSync } from 'node:fs';
import { LlmProvider } from ${JSON.stringify(PROVIDERS)};
const answers = JSON.parse(readFileSync(process.env.LOOPS_ANSWERS, 'utf8'));
export default new (class extends LlmProvider {
  async callStep(prompt) {
    appendFileSync(process.env.LOOPS_PROMPTS, JSON.stringify(prompt) + '\\n');
    return answers[prompt.split('\\n')[0]] ?? {};
  }
})();
`;
const HANDLERS = `export const boom = ({ id }) => ({
  id,
  execute: async () => { throw new Error('upstream refused ' + process.env.LOOPS_ENV_VALUE); },
});
`;

const homes: TempHome[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const h of homes.splice(0)) await h.cleanup();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface Drive {
  stdout: string;
  stderr: string;
  /** Every prompt the stand-in was sent, by its first line. */
  prompts: Record<string, string>;
  gate: PendingGate | undefined;
}

const indented = (text: string): string =>
  text
    .split('\n')
    .map((line) => `  ${line}`)
    .join('\n');
const block = (key: string, text: string): string[] => [`${key}: |-`, indented(text)];

/** An agent step, its prompt's first line its name; a gate when `message` is given. */
function step(
  name: string,
  options: {
    after?: string;
    prompt?: string;
    message?: string;
    display?: string;
    rule?: string;
  } = {},
): string {
  return indented(
    [
      `${name}:`,
      ...[
        `description: ${name}.`,
        'execution: agent',
        `depends_on: [${options.after ?? ''}]`,
        ...(options.rule !== undefined ? [`trigger_rule: ${options.rule}`] : []),
        ...block('prompt', `${name.toUpperCase()}${options.prompt ? `\n${options.prompt}` : ''}`),
        ...(options.message !== undefined
          ? [
              'trust: human_confirmed',
              'gate:',
              '  choices: [approve]',
              indented(block('message', options.message).join('\n')),
            ]
          : []),
        ...(options.display !== undefined ? block('display', options.display) : []),
      ].map((line) => indented(line)),
    ].join('\n'),
  );
}

/** A stand-in for Slack's webhook: every message posted to it, as its JSON text. */
async function slackStandIn(): Promise<{ url: string; posts: string[]; close: () => void }> {
  const posts: string[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (c: Buffer) => (body += c.toString()));
    request.on('end', () => {
      posts.push(body);
      response.end('ok');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}/hook`,
    posts,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

/** `realm agent` on a workflow of the given steps, to its end or to the first gate. */
async function drive(
  steps: string[],
  answers: Record<string, unknown>,
  slack?: { url: string; posts: string[] },
): Promise<Drive> {
  const project = mkdtempSync(join(tmpdir(), 'realm-loops-'));
  dirs.push(project);
  const home = await makeTempHome();
  homes.push(home);
  const write = (name: string, text: string): string => {
    const file = join(project, name);
    writeFileSync(file, text, 'utf8');
    return file;
  };
  write('package.json', '{ "type": "module" }\n');
  write('.env', `LOOPS_TOKEN=${SECRET}\n`);
  write('handlers.mjs', HANDLERS);
  write(
    'realm.yaml',
    [
      'version: 1',
      'secrets:',
      '  sources: [dotenv]',
      '  dotenv: .env',
      'handlers:',
      '  boom:',
      '    use: ./handlers.mjs#boom',
      '    config:',
      "      token: '${secret:LOOPS_TOKEN}'",
      ...(slack !== undefined
        ? [
            'notifiers:',
            '  slack_gate:',
            '    type: slack',
            '    config:',
            `      webhook_url: ${slack.url}`,
          ]
        : []),
      '',
    ].join('\n'),
  );
  const workflow = write(
    'workflow.yaml',
    ['id: loops', 'name: loops', 'version: 1', 'steps:', ...steps, ''].join('\n'),
  );
  const promptLog = write('prompts.jsonl', '');
  const child = spawn(
    process.execPath,
    [
      CLI,
      'agent',
      '--workflow',
      workflow,
      '--project',
      project,
      '--provider-module',
      pathToFileURL(write('provider.mjs', PROVIDER)).pathname,
    ],
    {
      cwd: project,
      env: {
        PATH: process.env['PATH'] ?? '',
        HOME: home.root,
        NO_COLOR: '1',
        LOOPS_ANSWERS: write('answers.json', JSON.stringify(answers)),
        LOOPS_PROMPTS: promptLog,
        LOOPS_ENV_VALUE: ENV_VALUE,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let stdout = '';
  let stderr = '';
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`no gate and no end in 40 s:\n${stdout}\n${stderr}`));
    }, 40_000);
    child.stdout.on('data', (c: Buffer) => {
      stdout += c.toString();
      // At a gate, the answer command is printed after the question: end the waiting drive there.
      if (slack === undefined && stdout.includes('⏸  Gate:') && stdout.includes('--choice')) {
        child.kill('SIGKILL');
      }
    });
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString()));
    // With Slack, the drive is ended once the gate's post has arrived.
    const posted = setInterval(() => {
      if (slack !== undefined && slack.posts.length > 0) child.kill('SIGKILL');
    }, 50);
    child.on('close', () => {
      clearInterval(posted);
      clearTimeout(timer);
      resolve();
    });
  });
  let gate: PendingGate | undefined;
  for await (const page of home.home.runStore.scan({}, { pageSize: 10 })) {
    for (const item of page.items) {
      if (item.kind === 'run') gate = item.run.record.pending_gate ?? gate;
    }
  }
  const prompts: Record<string, string> = {};
  for (const line of readFileSync(promptLog, 'utf8').split('\n').filter(Boolean)) {
    const prompt = JSON.parse(line) as string;
    prompts[prompt.split('\n')[0]!] = prompt;
  }
  return { stdout, stderr, prompts, gate };
}

/** What the gate's print shows, without its indent. */
const printed = (stdout: string): string =>
  stdout
    .split('\n')
    .map((line) => line.replace(/^ {3}/, ''))
    .join('\n');

const LINES = [
  '{% for f in context.resources.review.findings %}',
  '- {{ loop.index }} {{ f.location }}: {{ f.issue }}',
  '  {% for t in f.tags %}',
  '  {{ loop.index }} {{ t }} at {{ f.location }}',
  '  {% endfor %}',
  '{% endfor %}',
].join('\n');

const FINDINGS = [
  { location: 'a.ts:1', issue: 'no check', tags: ['x', 'y'] },
  { location: 'b.ts:2', issue: 'leak', tags: ['z'] },
  { location: 'c.ts:3', issue: 'typo', tags: [] },
];

const EXPANDED = [
  '- 1 a.ts:1: no check',
  '  1 x at a.ts:1',
  '  2 y at a.ts:1',
  '- 2 b.ts:2: leak',
  '  1 z at b.ts:2',
  '- 3 c.ts:3: typo',
].join('\n');

describe('text loops through realm agent', () => {
  it('check 1: one line per finding in a prompt, a question and a display, inner loops with their own item and count', async () => {
    const run = await drive(
      [
        step('review'),
        step('write', { after: 'review', prompt: `${LINES}\nDone.` }),
        step('approve', {
          after: 'write',
          message: `Approve?\n${LINES}\nDone.`,
          display: 'Shown:\n{% for f in findings %}\n* {{ f.location }}\n{% endfor %}\nEnd.',
        }),
      ],
      { REVIEW: { findings: FINDINGS }, APPROVE: { findings: FINDINGS } },
    );
    // (a) red when a tag's line is kept (blank lines appear), or when an inner line reads the outer
    //     loop's item or count; (b) prints the prompt, the stored question and the printed preview.
    expect({
      prompt: run.prompts['WRITE'],
      question: run.gate?.resolved_message,
      display: /Shown:[\s\S]*?End\./.exec(printed(run.stdout))?.[0],
    }).toEqual({
      prompt: `WRITE\n${EXPANDED}\nDone.`,
      question: `Approve?\n${EXPANDED}\nDone.`,
      display: 'Shown:\n* a.ts:1\n* b.ts:2\n* c.ts:3\nEnd.',
    });
  }, 60_000);

  it('check 2: where, sort and limit on a loop give the fifth finding only; the same display in Slack says it is not shown', async () => {
    const findings = [1, 2, 3, 4, 5, 6].map((id) => ({
      id,
      severity: id === 3 || id === 5 ? 'high' : 'low',
      score: id === 3 ? 9 : id === 5 ? 10 : 1,
    }));
    const loop = (list: string): string =>
      [
        `{% for f in ${list} | where: "severity", "high" | sort: "score", "down" | limit: 1 %}`,
        '- finding {{ f.id }}',
        '{% else %}',
        'none',
        '{% endfor %}',
      ].join('\n');
    const slack = await slackStandIn();
    try {
      const run = await drive(
        [
          step('review'),
          step('write', { after: 'review', prompt: loop('context.resources.review.findings') }),
          step('approve', { after: 'write', message: 'Approve?', display: loop('findings') }),
        ],
        { REVIEW: { findings }, APPROVE: { findings } },
        slack,
      );
      const post = slack.posts.join('\n');
      // (a) red when numbers are sorted as text (finding 3), the filtered list is numbered instead
      //     of the source (finding 1), or the shown value is judged ('none' in Slack); (b) prints
      //     the prompt, and whether the post says it (fake values only).
      expect({
        prompt: run.prompts['WRITE'],
        notShown: post.includes('[not shown: this depends on a hidden value]'),
        judged: /none|finding \d/.exec(post)?.[0],
      }).toEqual({ prompt: 'WRITE\n- finding 5\n', notShown: true, judged: undefined });
    } finally {
      slack.close();
    }
  }, 60_000);

  it('check 2: an if in a loop gives the two serious lines, an else the other four; the same display in Slack says neither; not, and, or and elif each decide their own lines', async () => {
    const findings = [1, 2, 3, 4, 5, 6].map((id) => ({
      id,
      severity: id === 3 || id === 5 ? 'high' : 'low',
      score: [1, 4, 9, 3, 10, 2][id - 1],
    }));
    const loop = (list: string, other: string[]): string =>
      [
        `{% for f in ${list} %}`,
        "{% if f.severity == 'high' %}",
        '- finding {{ f.id }}',
        ...other,
        '{% endif %}',
        '{% endfor %}',
      ].join('\n');
    const minor = ['{% else %}', '- minor {{ f.id }}'];
    const source = 'context.resources.review.findings';
    // One kind of line per word: A `and`, B `or` with `and` binding first, C `not`, D and E `elif`.
    const joined = [
      `{% for f in ${source} %}`,
      '{% if f.score > 2 and f.score < 5 %}',
      'A{{ f.id }}',
      '{% endif %}',
      "{% if f.id == 1 or f.score > 8 and f.severity == 'high' %}",
      'B{{ f.id }}',
      '{% endif %}',
      "{% if not f.severity == 'high' %}",
      'C{{ f.id }}',
      '{% endif %}',
      '{% if f.id < 3 %}',
      'D{{ f.id }}',
      '{% elif f.id < 5 %}',
      'E{{ f.id }}',
      '{% endif %}',
      '{% endfor %}',
    ].join('\n');
    const slack = await slackStandIn();
    try {
      const run = await drive(
        [
          step('review'),
          step('only', { after: 'review', prompt: loop(source, []) }),
          step('write', { after: 'only', prompt: loop(source, minor) }),
          step('joined', { after: 'write', prompt: joined }),
          step('approve', {
            after: 'joined',
            message: 'Approve?',
            display: loop('findings', minor),
          }),
        ],
        { REVIEW: { findings }, APPROVE: { findings } },
        slack,
      );
      const post = slack.posts.join('\n');
      // (a) red when a condition is not run, or is judged on the shown value ('minor' in Slack),
      //     or `and`, `or`, their binding, `not` or `elif` is read wrong (`joined`); (b) prints
      //     the prompts, and what the post says (fake values only).
      expect({
        only: run.prompts['ONLY'],
        both: run.prompts['WRITE'],
        joined: run.prompts['JOINED']?.split('\n').join(' ').trim(),
        notShown: post.includes('[not shown: this depends on a hidden value]'),
        judged: /(minor|finding) \S+/.exec(post)?.[0],
      }).toEqual({
        only: 'ONLY\n- finding 3\n- finding 5\n',
        both: 'WRITE\n- minor 1\n- minor 2\n- finding 3\n- minor 4\n- finding 5\n- minor 6\n',
        joined: 'JOINED B1 C1 D1 A2 C2 D2 B3 E3 A4 C4 E4 B5 C6',
        notShown: true,
        judged: undefined,
      });
    } finally {
      slack.close();
    }
  }, 60_000);

  it('check 3: an empty list gives the else part; a missing list with no else opens no question, filtered placeholders included', async () => {
    const empty = await drive(
      [
        step('review'),
        step('write', {
          after: 'review',
          prompt:
            '{% if context.resources.review.findings %}\nFix these findings:\n{% else %}\nNothing to fix.\n{% endif %}',
        }),
        step('approve', {
          after: 'write',
          message:
            '{% for f in context.resources.review.findings %}\n- {{ f.issue }}\n{% else %}\nNothing found.\n{% endfor %}',
        }),
      ],
      { REVIEW: { findings: [] } },
    );
    // (a) red when an empty list runs the body or drops the else part; (b) prints the question.
    expect(empty.gate?.resolved_message).toBe('Nothing found.\n');
    // (a) red when a name alone holding an empty list counts as `when:` counts it (true); (b)
    //     prints the prompt the AI got.
    expect(empty.prompts['WRITE']).toBe('WRITE\nNothing to fix.\n');

    const missing = await drive(
      [
        step('review'),
        step('approve', {
          after: 'review',
          message:
            '{% for f in context.resources.review.findings %}\n- {{ f.issue | upper }}\n{% endfor %}',
        }),
      ],
      { REVIEW: {} },
    );
    // (a) red when a missing list counts as empty, or when only the finished text is searched (the
    //     filtered placeholder passes that search); (b) prints the gate and the error lines.
    expect({
      gate: missing.gate?.resolved_message,
      refused: (missing.stdout + missing.stderr).includes(
        'gate.message has unresolvable references: context.resources.review.findings',
      ),
    }).toEqual({ gate: undefined, refused: true });
  }, 90_000);

  it('check 4: a declared secret in a finding is hidden in the prompt, the question and the display, also after a filter', async () => {
    const loop =
      '{% for f in context.resources.review.findings %}\n{{ f.issue }} / {{ f.issue | upper }}\n{% endfor %}';
    const findings = [{ issue: `key ${SECRET} in log` }];
    const run = await drive(
      [
        step('review'),
        step('write', { after: 'review', prompt: loop }),
        step('approve', {
          after: 'write',
          message: loop,
          display: '{% for f in findings %}\nShown {{ f.issue | upper }}\n{% endfor %}',
        }),
      ],
      { REVIEW: { findings }, APPROVE: { findings } },
    );
    const texts = [run.prompts['WRITE'], run.gate?.resolved_message, printed(run.stdout)];
    // (a) red when a value is filtered before it is masked (the secret shows in upper case), or
    //     when a loop's value is not masked; (b) prints the three texts (fake values only).
    expect({
      leaks: texts.map((t) => t?.toLowerCase().includes(SECRET)),
      shown: run.stdout.includes('Shown'),
    }).toEqual({ leaks: [false, false, false], shown: true });
  }, 60_000);

  it('check 4: a condition on a declared secret prints no branch, in the prompt, the question or the display', async () => {
    const branch = [
      '{% for f in context.resources.review.findings %}',
      `{% if f.token == '${SECRET}' %}`,
      'MATCHED',
      '{% else %}',
      'OTHER',
      '{% endif %}',
      '{% endfor %}',
    ].join('\n');
    const findings = [{ token: SECRET }];
    const run = await drive(
      [
        step('review'),
        step('write', { after: 'review', prompt: branch }),
        step('approve', {
          after: 'write',
          message: branch,
          display: branch.replace('context.resources.review.findings', 'findings'),
        }),
      ],
      { REVIEW: { findings }, APPROVE: { findings } },
    );
    const line = '[not shown: this depends on a hidden value]';
    const shown = /\[not shown[^\]]*\]|MATCHED|OTHER/g;
    // (a) red when the real value is judged and its branch printed; (b) prints which of the line
    //     and the two branch words each of the three texts holds.
    expect({
      prompt: run.prompts['WRITE']?.match(shown),
      question: run.gate?.resolved_message?.match(shown),
      display: printed(run.stdout).match(shown),
    }).toEqual({ prompt: [line], question: [line], display: [line, line] });
  }, 60_000);

  it("check 4: a step's failure message read through a loop is hidden in the question as without one", async () => {
    const run = await drive(
      [
        indented(
          [
            'boom:',
            '  description: Fail.',
            '  execution: auto',
            '  handler: boom',
            '  depends_on: []',
          ].join('\n'),
        ),
        step('approve', {
          after: 'boom',
          rule: 'one_failed',
          message: [
            'plain: {{ context.resources.$settlement.boom.message }}',
            '{% for s in context.resources.$settlement.boom %}',
            'looped: {{ s.message }}',
            '{% endfor %}',
          ].join('\n'),
        }),
      ],
      {},
    );
    const after = (text: string | undefined, label: string): string | undefined =>
      text
        ?.split('\n')
        .find((line) => line.startsWith(label))
        ?.slice(label.length);
    const question = run.gate?.resolved_message;
    const twin = run.gate?.resolved_message_shaped;
    // (a) red when the rules are given the item's name instead of its path: the looped line keeps
    //     the environment value and the twin's looped line is not shaped; (b) prints both texts.
    expect({
      plainHides: after(question, 'plain: ')?.includes(ENV_VALUE),
      loopedAsPlain: after(question, 'looped: ') === after(question, 'plain: '),
      twinShaped: after(twin, 'looped: ')?.startsWith('‹string, '),
      twinAsPlain: after(twin, 'looped: ') === after(twin, 'plain: '),
    }).toEqual({ plainHides: false, loopedAsPlain: true, twinShaped: true, twinAsPlain: true });
  }, 60_000);

  it('check 5: a list of 2,345 items gives 1,000 whole items and says how many there were', async () => {
    const findings = Array.from({ length: 2345 }, (_, i) => ({ n: i }));
    const run = await drive(
      [
        step('review'),
        step('write', {
          after: 'review',
          prompt:
            '{% for f in context.resources.review.findings %}\n- {{ f.n }}\n{% endfor %}\nDone.',
        }),
      ],
      { REVIEW: { findings } },
    );
    const lines = run.prompts['WRITE']?.split('\n') ?? [];
    // (a) red when the text is cut by characters, or the list is walked whole; (b) prints the
    //     count of lines and the last four.
    expect({ count: lines.length, end: lines.slice(-4) }).toEqual({
      count: 1003,
      end: ['- 998', '- 999', '…[cut: 1000 of 2345 items]', 'Done.'],
    });
  }, 60_000);

  it('check 6: a prompt that teaches Jinja reaches the AI exactly as written', async () => {
    // The second loop has an `else`: run, it would print that part; the first one's `if` alone would
    // keep it as written whoever's it is.
    const lesson = [
      'Write a template like this:',
      '{% for item in items %}',
      '  {% if item.ok %}',
      '  {{ item.name }}',
      '  {% endif %}',
      '{% endfor %}',
      '{% for tag in tags %}',
      '  {{ tag }}',
      '{% else %}',
      '  none',
      '{% endfor %}',
    ].join('\n');
    const run = await drive([step('write', { prompt: lesson })], {});
    // (a) red when every loop is run; (b) prints the prompt the AI got.
    expect(run.prompts['WRITE']).toBe(`WRITE\n${lesson}`);
  }, 60_000);
});
