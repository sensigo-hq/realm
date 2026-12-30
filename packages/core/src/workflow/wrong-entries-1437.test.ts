// #1437 and the rest of its class: an entry of the wrong kind in a workflow file gets a line that says
// where it stands and what must stand there, with the file's other problems beside it. The shop's
// refund workflow, written by hand and saved half finished. `commands/wrong-entries-1437.test.ts` in
// the command line's package tries every place of the published schema.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { expect, it } from 'vitest';
import { WorkflowError } from '../types/workflow-error.js';
import type { LoaderWarning } from './diagnostics.js';
import { loadWorkflowFromStringWithDiagnostics } from './yaml-loader.js';

/** What a person reads: the problems or that the file loads, then the warnings. Any other error is thrown on. */
function read(top: string, steps: string): string[] {
  const yaml = `id: refund\nname: Refund\nversion: 1\n${top}steps:\n${steps}`;
  const said = (warnings: readonly LoaderWarning[] = []): string[] =>
    warnings.map(({ code, severity, message }) => `${severity} ${code}: ${message}`);
  try {
    return ['loads', ...said(loadWorkflowFromStringWithDiagnostics(yaml).warnings)];
  } catch (err) {
    if (!(err instanceof WorkflowError)) throw err;
    return [...(err.errors ?? [err.message]), ...said(err.warnings)];
  }
}
const SHOP = 'mcp_servers:\n  - { id: shop, transport: stdio, command: node }\n';
const FETCH = '  fetch: { description: Fetch it., execution: auto, handler: h }\n';
const decide = (tools: string): string =>
  '  decide:\n    description: Decide it.\n    execution: agent\n    prompt: Decide.\n' +
  `    input_schema: { type: object }\n    tools: ${tools}\n`;

it('check 1: a tool that is not text gets a line with the right form, and the other problem is listed too', () => {
  const lineOf = (entry: string): string[] =>
    read(SHOP, decide(`['shop:refund', ${entry}, 'bank:pay']`));
  const line = (kind: string): string[] => [
    `Step 'decide': tools entry 2 must be a string in 'server_id:tool_name' format, not ${kind} (step at line 7)`,
    `Step 'decide': tools entry 'bank:pay' references unknown MCP server 'bank' (step at line 7)`,
  ];
  // (1) red when the kind of an entry is not asked: a map, a number and a list end in a TypeError;
  // (2) prints the lines.
  expect(['{ server: shop, tool: get_order }', '5', 'null', "['shop:refund']"].map(lineOf)).toEqual(
    [line('a map'), line('a number'), line('empty'), line('a list')],
  );
});

it('check 2: an empty tool server gets a line; one without an id, or a text, that no step uses loads as before', () => {
  const servers = (entry: string): string[] =>
    read(`mcp_servers:\n  - { id: shop, transport: stdio, command: node }\n  - ${entry}\n`, FETCH);
  // (1) red when every entry that is no map is refused, and when the empty one is not; (2) prints
  // the lines of each file.
  expect([
    servers('{ transport: stdio, command: node }'),
    servers('bank'),
    servers('null'),
    servers(''),
  ]).toEqual([
    ['loads'],
    ['loads'],
    ['mcp_servers entry 2 must be a map, not empty (line 6)'],
    // js-yaml gives an entry with nothing behind its dash no place of its own.
    ['mcp_servers entry 2 must be a map, not empty'],
  ]);
});

const EMPTY_STEP = `Step 'fetch' must be an object (step at line 5)`;

it('check 3: a step left empty gets its one line, also when the next step waits for it', () => {
  const pay =
    '  pay: { description: Pay it., execution: auto, handler: h, depends_on: [fetch, look] }\n';
  // (1) red when `depends_on` reads the empty step; (2) prints the lines.
  expect(read('', `  fetch:\n${pay}`)).toEqual([
    EMPTY_STEP,
    `Step 'pay': depends_on references unknown step 'look' (step at line 6)`,
  ]);
});

const CALL = '  first: { use_template: review, prefix: first }\n';
const GIVEN = '  second: { use_template: review, prefix: second, params: { tone: kind } }\n';
const templates = (...lines: string[]): string =>
  `templates:\n  review:${lines.map((line) => `\n    ${line}`).join('')}\n`;
const CHECK = 'steps: { check: { description: "{{ tone }}", execution: auto, handler: h } }';

it('check 4: what stands empty around the steps gets its line, and all of the templates are told at once', () => {
  const both = read(templates(), `  fetch:\n${CALL}`);
  const seen = {
    context: read('workflow_context:\n', FETCH),
    source: read('workflow_context:\n  rules:\n    source:\n', FETCH),
    // An empty template and an empty step.
    both,
    'no steps': read(templates('params: { tone: { default: kind } }'), CALL),
    'steps left empty': read(templates('steps:'), CALL),
    'its step left empty': read(templates('steps:', '  check:', '  pay: 5'), CALL),
    'a parameter left empty': read(templates('params:', '  tone:', CHECK), CALL + GIVEN),
  };
  // (1) red for each place whose kind is not asked first, and when a template's step is refused
  // under a name that the file does not have; (2) prints the lines of each file.
  expect(seen).toEqual({
    context: [`'workflow_context' must be a map, not empty (line 4)`],
    source: ['workflow_context.rules.source.path is required (line 5)'],
    both: [
      'templates.review must be a map, not empty (line 5)',
      `Step 'fetch' must be an object (step at line 7)`,
    ],
    'no steps': [`templates.review: missing 'steps' (line 5)`],
    'steps left empty': ['templates.review.steps must be a map, not empty (line 6)'],
    'its step left empty': [
      'templates.review.steps.check must be a map, not empty (line 7)',
      'templates.review.steps.pay must be a map, not a number (line 8)',
    ],
    'a parameter left empty': ['templates.review.params.tone must be a map, not empty (line 7)'],
  });
  // (1) red when a template that no step uses is judged, or an empty parameter that each step gives:
  // such files load today; (2) prints the lines of each file.
  expect({
    unused: read(templates(), FETCH),
    given: read(templates('params:', '  tone:', CHECK), GIVEN),
  }).toEqual({ unused: ['loads'], given: ['loads'] });
});

it('check 5: `tools` that is no list gets a warning with the list to write, and left empty it means no tools', () => {
  const warning = (kind: string, write: string): string[] => [
    'loads',
    `warn TOOLS_NOT_A_LIST: Step 'decide': 'tools' must be a list, not ${kind}; realm agent can't use it ` +
      `like this. Write ${write}. From 0.53.0 on, validate, register and watch refuse it (step at line 7)`,
  ];
  const anyList = 'a list, such as tools: [server_id:tool_name]';
  // (1) red when text is taken for a list, and when what the file has is repeated though it is not
  // one tool; (2) prints the lines of each file.
  expect(
    ['shop:get_order', '"shop:get_order, shop:refund"', '{ shop: get_order }', ''].map((tools) =>
      read(SHOP, decide(tools)),
    ),
  ).toEqual([
    warning('a string', 'tools: [shop:get_order]'),
    warning('a string', anyList),
    warning('a map', anyList),
    ['loads'],
  ]);
  // (1) red when it is warned about where `tools` is refused anyway; (2) prints the codes.
  expect(
    read(SHOP, FETCH.replace('handler: h', 'handler: h, tools: shop:get_order')).filter((line) =>
      line.includes('TOOLS_NOT_A_LIST'),
    ),
  ).toEqual([]);
});
