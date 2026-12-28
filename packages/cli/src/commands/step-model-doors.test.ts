// step-model-doors.test.ts — a wrong `model` or `defaults` in a workflow file is refused by the BUILT
// `realm workflow validate`, with its sentence and its line. The harm behind it: the step that sorts
// Maria's e-mail should run on Haiku, runs on another model, and nothing says so.
//
// Each row carries, in its name, what is wrong with the file: (1) it is red when that row's check is
// taken out of the loader; (2) it prints what the command said.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));

let home: string;
beforeAll(() => void (home = mkdtempSync(join(tmpdir(), 'realm-step-model-'))));
afterAll(() => rmSync(home, { recursive: true, force: true }));

/** What the built command says of this file, both streams, and its exit code. */
function validate(yaml: string): { code: number | null; said: string } {
  const file = join(home, 'workflow.yaml');
  writeFileSync(file, yaml);
  const env = { PATH: process.env['PATH'] ?? '', HOME: home, NO_COLOR: '1' };
  const r = spawnSync(process.execPath, [CLI, 'workflow', 'validate', file], {
    env,
    encoding: 'utf8',
  });
  return { code: r.status, said: r.stdout + r.stderr };
}

const step = (name: string, kind: string, ...lines: string[]): string =>
  [
    `  ${name}:`,
    `    description: ${name}.`,
    `    execution: ${kind}`,
    ...lines.map((l) => `    ${l}`),
  ]
    .join('\n')
    .concat('\n');
const WRITE = step('write', 'agent', 'prompt: Write to her.');
/** The file: `top` after its first three lines, then the steps. */
const file = (top: string, ...steps: string[]): string =>
  `id: refund\nname: refund\nversion: 1\n${top}steps:\n${steps.join('')}`;
const DEFAULTS = 'defaults:\n  model: claude-sonnet-5-5\n';

const ELSEWHERE = (name: string): string =>
  `Step '${name}': 'model' is only valid on execution: agent steps — it chooses the model that answers the step's request, and no other kind makes one, so here it would choose nothing. Move it to the agent step it should choose for, or remove it.`;
const VALUE = (where: string, got: string): string =>
  `${where} must be a model id such as 'claude-haiku-5-5' or 'openai:gpt-6.2', written out (got ${got}).`;
const MAP = `'defaults' must be a map with 'model', the model of every agent step that names none. YAML shared between steps goes under a field that starts with 'x-', such as 'x-shared'. (line 4)`;
const unknown = (member: string): string => `UNKNOWN_WORKFLOW_KEY '${member}'`;
const model = (value: string): string =>
  file('', step('sort', 'agent', 'prompt: Sort it.', `model: ${value}`));

const template = (value: string): string =>
  file(
    `templates:
  ask:
    params:
      m: { required: true }
    steps:
      sort:
        description: Sort it.
        execution: agent
        prompt: Sort it.
        model: '{{ m }}'
`,
    `  one:\n    use_template: ask\n    prefix: a\n    params: { m: '${value}' }\n`,
  );

const REFUSED: Array<[wrong: string, yaml: string, ...said: string[]]> = [
  [
    '`model` on an auto step',
    file('', step('pay', 'auto', 'handler: pay', 'model: claude-haiku-5-5')),
    `${ELSEWHERE('pay')} A handler that calls a model chooses it in its own code. (line 9)`,
  ],
  [
    '`model` on a guard step',
    file(
      '',
      WRITE,
      step('stop', 'guard', 'depends_on: [write]', "abort_unless: write.ok == 'yes'", 'model: x-1'),
    ),
    `${ELSEWHERE('stop')} (line 14)`,
  ],
  [
    '`model` on a finalizer step',
    file('', WRITE, step('tidy', 'finalizer', 'handler: tidy', 'on_outcome: always', 'model: x-1')),
    `${ELSEWHERE('tidy')} (line 14)`,
  ],
  ['a model that is a number', model('5'), `${VALUE("Step 'sort': 'model'", '5')} (line 9)`],
  ['an empty model', model("''"), `${VALUE("Step 'sort': 'model'", '""')} (line 9)`],
  ['a model of only spaces', model("'  '"), `${VALUE("Step 'sort': 'model'", '"  "')} (line 9)`],
  ['only a vendor', model("'openai:'"), `${VALUE("Step 'sort': 'model'", '"openai:"')} (line 9)`],
  [
    'a placeholder left in a step',
    model("'{{ run.params.m }}'"),
    `${VALUE("Step 'sort': 'model'", '"{{ run.params.m }}"')} (line 9)`,
  ],
  [
    'only a vendor, as the default',
    file("defaults:\n  model: 'openai:'\n", WRITE),
    `${VALUE("'defaults.model'", '"openai:"')} (line 5)`,
  ],
  ['`defaults` that is not a map', file('defaults: claude-sonnet-5-5\n', WRITE), MAP],
  ['`defaults` without `model`', file('defaults: {}\n', WRITE), MAP],
  [
    '`defaults` with another member',
    file(`${DEFAULTS}  colour: red\n`, WRITE),
    "unknown key 'defaults.colour' (line 6)",
    unknown('defaults.colour'),
  ],
  [
    '`defaults` in a workflow without an agent step',
    file(DEFAULTS, step('pay', 'auto', 'handler: pay')),
    `'defaults.model' would choose nothing: this workflow has no agent step, and only an agent step asks a model. Add the agent step it is for, or remove it. (line 5)`,
  ],
  [
    '`model` at the top of the file',
    file('model: claude-sonnet-5-5\n', WRITE),
    "unknown key 'model' (line 4) — ignored (not a recognized workflow field) — to choose the model of the agent steps, write 'defaults:' with 'model:' under it, or 'model' on a step.",
    unknown('model'),
  ],
  [
    'a template filled in with only a vendor',
    template('openai:'),
    VALUE("Step 'a_sort': 'model'", '"openai:"'),
  ],
];

describe('check 4: a wrong model is refused at the door', () => {
  it.each(REFUSED)(
    '%s',
    (_wrong, yaml, ...said) => {
      const got = validate(yaml);
      const missing = said.filter((sentence) => !got.said.includes(sentence));
      expect({ ...got, missing }).toEqual({ code: 1, said: got.said, missing: [] });
    },
    30_000,
  );

  it('the good files pass: the refund workflow, a default no step needs, a template filled in', () => {
    const sort = step('sort', 'agent', 'prompt: Sort it.', 'model: claude-haiku-5-5');
    const check = step('check', 'agent', 'prompt: Check it.', "model: 'openai:gpt-6.2'");
    // (1) red when a check refuses what is right, (2) prints what the command said of each file.
    for (const yaml of [
      file(DEFAULTS, sort, check, WRITE),
      file(DEFAULTS, sort),
      template('claude-haiku-5-5'),
    ])
      expect(validate(yaml)).toMatchObject({ code: 0 });
  }, 60_000);
});
