// #1437 and the rest of its class, on the command line: whatever stands wrong in a workflow file,
// `realm workflow validate` answers in its own words, never with a programmer's error. First a wrong
// value at every place of a file, through the command itself; then what the BUILT `realm` does when
// the last tool of a step was taken out and `tools:` was left.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkflowError, type WorkflowDefinition } from '@sensigo/realm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BOTH_KEYS, makeModelShop, step } from '../test-support/model-shop.js';
import { validateCommand } from './validate.js';

type Obj = Record<string, unknown>;
type Place = readonly (string | number)[];

const auto = (more: Obj = {}): Obj => ({
  description: 'd',
  execution: 'auto',
  handler: 'h',
  ...more,
});
/** A good file: ordinary steps that wait for each other, a guard, an agent with a tool, a text of the shop. */
const PLAIN: Obj = {
  id: 'refund',
  name: 'Refund',
  version: 1,
  mcp_servers: [{ id: 'shop', transport: 'stdio', command: 'node' }],
  workflow_context: { rules: { source: { path: 'rules.md' } } },
  steps: {
    fetch: auto(),
    check: {
      description: 'd',
      execution: 'guard',
      depends_on: ['fetch'],
      abort_unless: 'fetch.ok == true',
      abort_message: 'm',
    },
    decide: {
      description: 'd',
      execution: 'agent',
      depends_on: ['fetch'],
      prompt: 'p',
      input_schema: { type: 'object' },
      tools: ['shop:get_order'],
    },
    pay: auto({ depends_on: ['decide'] }),
  },
};
/** The same with a template, used once with its parameter given and once without. One fault can hide another, so both. */
const WITH_TEMPLATE: Obj = {
  ...PLAIN,
  templates: {
    review: {
      params: { tone: { default: 'kind' } },
      steps: { check: auto({ description: '{{ tone }}' }) },
    },
  },
  steps: {
    ...(PLAIN['steps'] as Obj),
    first: { use_template: 'review', prefix: 'first' },
    second: { use_template: 'review', prefix: 'second', params: { tone: 'plain' } },
  },
};

const SCHEMA = JSON.parse(
  readFileSync(
    new URL('../../../../docs/reference/workflow/workflow.schema.json', import.meta.url),
    'utf8',
  ),
) as Obj;
/** What a part of the schema says of a map's keys, a list's items and a map's other entries, through its references and choices. */
function shapeOf(part: unknown, depth = 0): { keys: Map<string, unknown>; items: unknown[] } {
  const found = { keys: new Map<string, unknown>(), items: [] as unknown[] };
  if (typeof part !== 'object' || part === null || depth > 6) return found;
  const its = part as Obj;
  const ref = its['$ref'] as string | undefined;
  const target = ref
    ?.split('/')
    .slice(1)
    .reduce<unknown>((at, name) => (at as Obj)[name], SCHEMA);
  for (const [key, value] of Object.entries((its['properties'] as Obj | undefined) ?? {})) {
    found.keys.set(key, value);
  }
  if (typeof its['additionalProperties'] === 'object')
    found.keys.set('other', its['additionalProperties']);
  if (typeof its['items'] === 'object') found.items.push(its['items']);
  const choices = ['allOf', 'anyOf', 'oneOf'].flatMap((word) => (its[word] as unknown[]) ?? []);
  for (const more of [target, ...choices, its['if'], its['then'], its['else']]) {
    const { keys, items } = shapeOf(more, depth + 1);
    for (const [key, value] of keys) if (!found.keys.has(key)) found.keys.set(key, value);
    found.items.push(...items);
  }
  return found;
}
/** Every place under `at` that the schema names, five levels deep. */
function named(part: unknown, at: Place, left = 5): Place[] {
  if (left === 0) return [];
  const { keys, items } = shapeOf(part);
  return [
    ...[...keys].map(([key, value]) => [[...at, key], value] as const),
    ...items.slice(0, 1).map((value) => [[...at, 0], value] as const),
  ].flatMap(([place, value]) => [place, ...named(value, place, left - 1)]);
}
/** Every place that a file itself has. */
const written = (value: unknown, at: Place = []): Place[] =>
  typeof value !== 'object' || value === null
    ? []
    : Object.entries(value).flatMap(([key, its]) => {
        const place = [...at, Array.isArray(value) ? Number(key) : key];
        return [place, ...written(its, place)];
      });
const top = shapeOf(SCHEMA).keys;
const steps = shapeOf(top.get('steps')).keys.get('other');
function placesOf(file: Obj): Place[] {
  const all = [
    ...named(SCHEMA, []).filter(([first]) => first !== 'steps'),
    ...['pay', 'check', 'decide'].flatMap((name) => named(steps, ['steps', name])),
    ...written(file),
  ];
  return [...new Map(all.map((place) => [JSON.stringify(place), place])).values()];
}
/** `file` with `value` at `place`; what is not there on the way is made. */
function put(file: Obj, place: Place, value: unknown): Obj {
  const copy = structuredClone(file);
  let at = copy as Record<string | number, unknown>;
  for (const [i, key] of place.slice(0, -1).entries()) {
    const isList = typeof place[i + 1] === 'number';
    const its = at[key];
    if (typeof its !== 'object' || its === null || Array.isArray(its) !== isList)
      at[key] = isList ? [] : {};
    at = at[key] as Record<string | number, unknown>;
  }
  at[place.at(-1)!] = value;
  return copy;
}

let folder: string | undefined;
afterEach(() => {
  vi.restoreAllMocks();
  if (folder !== undefined) rmSync(folder, { recursive: true, force: true });
  folder = undefined;
});

describe('a wrong value at every place', () => {
  class Ended extends Error {}
  const files = [
    ['a file without templates', PLAIN],
    ['a file with a template', WITH_TEMPLATE],
  ] as const;
  const WRONG = [
    ['nothing', null],
    ['a number', 5],
    ['a text', 'x'],
    ['an empty list', []],
    ['an empty map', {}],
  ] as const;
  const cases = files.flatMap(([which, file]) =>
    WRONG.map(([kind, value]) => [kind, which, file, value] as const),
  );

  it.each(cases)(
    'check 6: %s at every place of %s: validate answers in its own words',
    async (_kind, _which, file, value) => {
      folder = mkdtempSync(join(tmpdir(), 'realm-wrong-entries-'));
      writeFileSync(join(folder, 'rules.md'), 'x');
      const path = join(folder, 'workflow.yaml');
      for (const channel of ['log', 'warn', 'error'] as const) {
        vi.spyOn(console, channel).mockImplementation(() => {});
      }
      vi.spyOn(process, 'exit').mockImplementation((code) => {
        throw new Ended(String(code));
      });
      /** `ends <code>`, or the error that is not Realm's. */
      const validate = async (doc: Obj): Promise<string> => {
        writeFileSync(path, JSON.stringify(doc)); // JSON is YAML
        try {
          await validateCommand.parseAsync(['node', 'validate', path]);
          return 'ends 0';
        } catch (err) {
          if (err instanceof Ended) return `ends ${err.message}`;
          return err instanceof WorkflowError ? 'refused' : String(err);
        }
      };
      const places = placesOf(file);
      const broken: string[] = [];
      for (const place of places) {
        const answer = await validate(put(file, place, value));
        if (!/^(ends \d|refused)/.test(answer)) {
          broken.push(`${place.join('.')} = ${JSON.stringify(value)}: ${answer}`);
        }
      }
      // (1) red when a check of the loader reads an entry before it asks what kind it is; when the
      // file itself is not good, or fewer places are tried, the test would prove less than it says;
      // (2) prints each place, the value and the error, and what the file itself gives.
      expect({ broken, good: await validate(file), isWide: places.length > 330 }).toEqual({
        broken: [],
        good: 'ends 0',
        isWide: true,
      });
    },
  );
});

it('check 5: `tools:` left empty: validate, register and the agent take the step as one without tools, and so for a copy that an older Realm kept', async () => {
  const shop = await makeModelShop();
  try {
    const decide = (tools: string): string =>
      step('decide', '', undefined, `, input_schema: { type: object }, tools: ${tools}`);
    const AGENT = ['--provider', 'anthropic', '--model', 'claude-sonnet-5-5'];
    /** Whether each request that came offers the shop's tool. */
    const offered = (): boolean[] => shop.bodies.map(({ raw }) => raw.includes('get_order'));
    const validate = (...args: string[]) => shop.realm({}, ['workflow', 'validate', ...args]);

    shop.write('', decide(''));
    const seen = {
      validate: await validate('refund.yaml'),
      register: await shop.realm({}, ['workflow', 'register', 'refund.yaml']),
      agent: await shop.agent(BOTH_KEYS, '--register', ...AGENT),
    };
    // A copy as 0.51.0 kept it, and a run that is open on it.
    const { runStore, workflowStore } = shop.h.home;
    const old = await workflowStore.get('refund');
    const { decide: its } = old.steps;
    const kept = {
      ...old,
      id: 'older',
      steps: { decide: { ...its, tools: null } },
    } as unknown as WorkflowDefinition;
    await workflowStore.register(kept);
    const { record } = await runStore.create({
      workflowId: 'older',
      workflowVersion: 1,
      params: {},
    });
    const older = {
      validate: await validate('--registered', 'older'),
      agent: await shop.realm(BOTH_KEYS, ['agent', '--run-id', record.id, ...AGENT]),
    };
    const codes = (of: Record<string, { code: unknown }>) =>
      Object.fromEntries(Object.entries(of).map(([name, { code }]) => [name, code]));
    // (1) red when the loader keeps the empty `tools:`, and when a reader of a kept copy asks an empty
    // one for its length; (2) prints the exit codes, whether a tool was offered, and what was said.
    expect({
      codes: codes(seen),
      older: codes(older),
      offered: offered(),
      loaded: its!.tools,
      isTold: [...Object.values(seen), ...Object.values(older)]
        .map(({ said }) => said)
        .filter((said) => /TypeError|reading '/.test(said)),
    }).toEqual({
      codes: { validate: 0, register: 0, agent: 0 },
      older: { validate: 0, agent: 0 },
      offered: [false, false],
      loaded: [],
      isTold: [],
    });

    shop.write(
      `mcp_servers: [{ id: shop, transport: stdio, command: node }]\n`,
      decide('shop:get_order'),
    );
    const text = [await validate('refund.yaml'), await validate('refund.yaml', '--strict')];
    // (1) red when the text is refused already, or not warned about; (2) prints the codes and words.
    expect(
      text.map(({ code, said }) => [code, /'tools' must be a list.*/.exec(said)?.[0]]),
    ).toEqual(
      [0, 1].map((code) => [
        code,
        `'tools' must be a list, not a string; realm agent can't use it like this. Write tools: ` +
          '[shop:get_order]. From 0.53.0 on, validate, register and watch refuse it (step at line 6)',
      ]),
    );
  } finally {
    await shop.close();
  }
}, 60_000);
