// get-workflow-schema-cp3a-ii.test.ts — CP-3a-ii: the MCP tool `get_workflow_schema`, over a real
// server on a temp home (in-memory transport; the SDK's own client). It returns the JSON Schema of
// workflow.yaml for the installed `@sensigo/realm` — whole, or one of eight parts by name — as the
// server's shaped reply, and it is a reading tool every way lists.
// - 4(a): without `part`, the reply's `schema` serialized the generator's way is the committed file,
//   byte for byte, under every way and under a manifest that withholds a string the document carries;
// - 4(b): each of the seven single-node parts is the file's node at its place; `top` is the file with
//   those seven nodes removed; the eight parts hold every leaf of the file once, and put back at their
//   places they are the file;
// - 4(e): a `--read-only` key, a `--workflows` key and a key allowed it may call it; a key allowed only
//   list_workflows is refused before the tool's body runs;
// - 4(f): `tools/list` lists it with its title and `readOnlyHint: true` under each way, and the
//   per-way counts the docs state;
// - 4(g): every part's reply is under the ceiling with no `warnings`; the whole document's reply opens
//   with the overflow line and the tool's way out, and carries the document uncut.
// Beside each cell: (a) the break that turns it red; (b) what it prints on failure.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  CURRENT_WORKFLOW_SCHEMA_VERSION,
  compileDisclosure,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { createRealmMcpServer, type RealmMcpServerOptions } from '../server.js';
import { REPLY_CEILING_CHARS, overflowLine } from '../render-reply.js';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';
import { WORKFLOW_SCHEMA_PARTS, WORKFLOW_SCHEMA_WAY_OUT } from './get-workflow-schema.js';

type Json = Record<string, unknown>;
interface Result {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const FILE_TEXT = readFileSync(join(ROOT, 'docs/reference/workflow/workflow.schema.json'), 'utf8');
const BUDGET = 120_000;
const ASK = "Ask the server's operator for a key that allows it.";
const MINE: WorkflowDefinition = {
  id: 'cp3a-ii-mine',
  name: 'mine',
  version: 1,
  schema_version: CURRENT_WORKFLOW_SCHEMA_VERSION,
  steps: { a: { description: 'A step.', execution: 'agent', depends_on: [] } },
};

/** A declared value the document's own text carries (every word list's description): a manifest that
 *  withholds it, so a disclosure walk that reached the document's nested strings would change them. */
const IN_THE_DOCUMENT = 'A later release may add words';
const WITHHOLDING = compileDisclosure([{ value: IN_THE_DOCUMENT, source: 'declared:CP3A_II' }], {
  declared: 'resolved',
  audience: 'agent',
  environment: 'swept',
}).set;

/** The tool's description on `tools/list`, in the prompt's Words. */
const DESCRIPTION =
  'Read the JSON Schema of workflow.yaml for this version of Realm: every field, every word list, which keys a step of each kind may carry and which keys need another. Ask for one part — part: top, steps:auto, steps:agent, steps:guard, steps:finalizer, steps:template, trigger or defs — to stay under the reply limit; without part, the whole document, which is past the limit, so its reply opens with a warning line. Read it before writing a workflow file for realm workflow register; create_workflow takes its own, smaller shape, described by its parameters.';

/** The generator's serialization: two-space indent, a final newline. */
const generated = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** The seven single-node places in the committed file, read from its own structure. */
type Place = (string | number)[];
function placesIn(file: Json): Record<string, Place> {
  const entry = ['properties', 'steps', 'additionalProperties'];
  const arms = ((file['properties'] as Json)['steps'] as Json)['additionalProperties'] as Json;
  const allOf = (arms['else'] as Json)['allOf'] as Json[];
  const arm = (kind: string): Place => {
    const at = allOf.findIndex(
      (a) => (((a['if'] as Json)['properties'] as Json)['execution'] as Json)['const'] === kind,
    );
    return [...entry, 'else', 'allOf', at, 'then'];
  };
  return {
    'steps:auto': arm('auto'),
    'steps:agent': arm('agent'),
    'steps:guard': arm('guard'),
    'steps:finalizer': arm('finalizer'),
    'steps:template': [...entry, 'then'],
    trigger: ['properties', 'trigger'],
    defs: ['$defs'],
  };
}
const nodeAt = (node: unknown, place: Place): unknown =>
  place.reduce<unknown>((at, key) => (at as Record<string | number, unknown>)[key], node);
/** The parent at `place` and the key there. */
const parentOf = (node: unknown, place: Place) => ({
  parent: nodeAt(node, place.slice(0, -1)) as Record<string | number, unknown>,
  key: place.at(-1)!,
});
/** Every leaf (a value that is not a non-empty object or list), by its path. */
function leaves(node: unknown, path = '', out: string[] = []): string[] {
  if (node !== null && typeof node === 'object' && Object.keys(node).length > 0) {
    for (const [k, v] of Object.entries(node)) leaves(v, `${path}/${k}`, out);
  } else out.push(path);
  return out;
}

const handles: TempHome[] = [];
const clients: Client[] = [];
let home: TempHome;
beforeAll(async () => {
  home = await makeTempHome();
  handles.push(home);
  await home.stores.workflowStore.register(MINE);
}, BUDGET);
afterAll(async () => {
  for (const c of clients.splice(0)) await c.close();
  for (const h of handles.splice(0)) await h.cleanup();
}, BUDGET);

async function connect(extra: Partial<RealmMcpServerOptions> = {}, forms = false) {
  const server = createRealmMcpServer({ ...home.stores, ...extra });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: 'cp3a-ii', version: '0' },
    forms ? { capabilities: { elicitation: { form: {} } } } : {},
  );
  await Promise.all([server.connect(st), client.connect(ct)]);
  clients.push(client);
  const call = async (tool: string, args: Json) =>
    (await client.callTool({ name: tool, arguments: args })) as Result;
  return { client, call };
}
const textOf = (r: Result): string => r.content[0]!.text;
const bodyOf = (r: Result): Json => JSON.parse(textOf(r)) as Json;

describe('CP-3a-ii check 4(a) — the whole document is the committed file', () => {
  it(
    'without part, JSON.stringify(reply.schema, null, 2) + "\\n" is the file, and the same bytes under every way and under a manifest that withholds a string the document carries',
    async () => {
      const ways: Record<string, string> = {};
      for (const [way, extra] of [
        ['withheld', { gateAnswers: 'withheld' }],
        ['asked', { gateAnswers: 'asked' }],
        ['permitted', { gateAnswers: 'permitted' }],
        ['withholding', { gateAnswers: 'permitted', disclosureProvider: async () => WITHHOLDING }],
      ] as const) {
        const { call } = await connect(extra as Partial<RealmMcpServerOptions>);
        ways[way] = generated(bodyOf(await call('get_workflow_schema', {}))['schema']);
      }
      // The withholding way can fail: the document carries the declared value.
      expect(FILE_TEXT.includes(IN_THE_DOCUMENT), IN_THE_DOCUMENT).toBe(true);
      // (a) red when the tool serves another document, re-serializes it with another key order, or the
      //     disclosure walk touches a nested key; (b) prints, per way, whether it equals the file, and
      //     the sizes.
      expect(
        Object.fromEntries(
          Object.entries(ways).map(([way, text]) => [way, [text === FILE_TEXT, text.length]]),
        ),
      ).toStrictEqual({
        withheld: [true, FILE_TEXT.length],
        asked: [true, FILE_TEXT.length],
        permitted: [true, FILE_TEXT.length],
        withholding: [true, FILE_TEXT.length],
      });
    },
    BUDGET,
  );
});

describe('CP-3a-ii check 4(b) — the eight parts partition the document', () => {
  it(
    'each single-node part is the file’s node at its place, top is the file without the seven, every leaf is in one part, and put back they are the file',
    async () => {
      const { call } = await connect();
      const parts: Record<string, Json> = {};
      const named: Record<string, unknown> = {};
      for (const part of WORKFLOW_SCHEMA_PARTS) {
        const body = bodyOf(await call('get_workflow_schema', { part }));
        parts[part] = body['schema'] as Json;
        named[part] = body['part'];
      }
      const file = JSON.parse(FILE_TEXT) as Json;
      const places = placesIn(file);
      // The file with the seven nodes removed, cut from a parsed copy (key order kept).
      const rest = JSON.parse(FILE_TEXT) as Json;
      for (const place of Object.values(places)) {
        const { parent, key } = parentOf(rest, place);
        delete parent[key];
      }
      // Put back: top, with each node set at its place, at the index it holds in the file.
      const rebuilt = JSON.parse(JSON.stringify(parts['top'])) as Json;
      for (const [part, place] of Object.entries(places)) {
        const { parent, key } = parentOf(rebuilt, place);
        const { parent: inFile } = parentOf(file, place);
        const order = Object.keys(inFile);
        const entries = Object.entries(parent);
        entries.splice(order.indexOf(String(key)), 0, [String(key), parts[part]]);
        for (const k of Object.keys(parent)) delete parent[k];
        Object.assign(parent, Object.fromEntries(entries));
      }
      const perPart = Object.fromEntries(
        WORKFLOW_SCHEMA_PARTS.map((part) => [
          part,
          generated(parts[part]) === generated(part === 'top' ? rest : nodeAt(file, places[part]!)),
        ]),
      );
      const counted = WORKFLOW_SCHEMA_PARTS.map((p) => leaves(parts[p]).length);
      // (a) red when a part is cut at the wrong node, `top` keeps a part's node or drops one of its
      //     own, or a leaf is in no part or in two; (b) prints, per part, whether it is the file's
      //     piece, the leaf counts and whether the rebuilt document is the file.
      expect({
        named,
        perPart,
        leaves: counted.reduce((a, b) => a + b, 0),
        fileLeaves: leaves(file).length,
        rebuilt: generated(rebuilt) === FILE_TEXT,
      }).toStrictEqual({
        named: Object.fromEntries(WORKFLOW_SCHEMA_PARTS.map((p) => [p, p])),
        perPart: Object.fromEntries(WORKFLOW_SCHEMA_PARTS.map((p) => [p, true])),
        leaves: leaves(file).length,
        fileLeaves: 792,
        rebuilt: true,
      });
    },
    BUDGET,
  );
});

describe('CP-3a-ii check 4(g) — the sizes and the ceiling', () => {
  it(
    'every part’s reply is under the ceiling with no warnings; the whole’s opens with the overflow line and the way out, its schema uncut',
    async () => {
      const { call } = await connect();
      const sizes: Record<string, number> = {};
      const warned: Record<string, boolean> = {};
      for (const part of WORKFLOW_SCHEMA_PARTS) {
        const r = await call('get_workflow_schema', { part });
        sizes[part] = textOf(r).length;
        warned[part] = 'warnings' in bodyOf(r);
      }
      const whole = await call('get_workflow_schema', {});
      const body = bodyOf(whole);
      const unlined = { ...body };
      delete unlined['warnings'];
      const size = JSON.stringify(unlined, null, 2).length;
      // The sizes, for the report and the docs' "about" figures.
      console.log(`get_workflow_schema reply sizes: ${JSON.stringify({ ...sizes, whole: size })}`);
      // (a) red when a part's reply passes the ceiling or carries warnings, the whole is shortened, or
      //     its line lacks the way out or is not the first key; (b) prints the sizes, the keys and the
      //     line.
      expect({
        over: Object.entries(sizes).filter(([, n]) => n > REPLY_CEILING_CHARS),
        warned: Object.entries(warned).filter(([, w]) => w),
        wholeOver: size > REPLY_CEILING_CHARS,
        keys: Object.keys(body),
        line: (body['warnings'] as string[])[0],
        warnings: (body['warnings'] as string[]).length,
        uncut: generated(body['schema']) === FILE_TEXT,
      }).toStrictEqual({
        over: [],
        warned: [],
        wholeOver: true,
        keys: ['warnings', 'status', 'schema', 'disclosure'],
        line: overflowLine(size, { arm: 'guard', wayOut: WORKFLOW_SCHEMA_WAY_OUT }),
        warnings: 1,
        uncut: true,
      });
      expect((body['warnings'] as string[])[0]).toMatch(
        / nothing in this reply is shortened\. Ask for one part \(part: top, steps:auto, steps:agent, steps:guard, steps:finalizer, steps:template, trigger or defs\) to stay under it\.$/,
      );
    },
    BUDGET,
  );
});

describe('CP-3a-ii check 4(f) — tools/list under each way', () => {
  it(
    'listed with its title, readOnlyHint and description under withheld, asked (with and without forms) and permitted; the counts the docs state',
    async () => {
      const rows: Record<string, unknown> = {};
      for (const [way, extra, forms] of [
        ['withheld', { gateAnswers: 'withheld' }, false],
        ['asked, no forms', { gateAnswers: 'asked' }, false],
        ['asked, forms', { gateAnswers: 'asked' }, true],
        ['permitted', { gateAnswers: 'permitted' }, false],
        [
          'a read-only key',
          { gateAnswers: 'permitted', limits: { caller: 'd', readOnly: true } },
          false,
        ],
      ] as const) {
        const { client } = await connect(extra as Partial<RealmMcpServerOptions>, forms);
        const tools = (await client.listTools()).tools;
        const mine = tools.find((t) => t.name === 'get_workflow_schema');
        rows[way] = {
          count: tools.length,
          title: mine?.title,
          readOnly: mine?.annotations?.readOnlyHint,
          description: mine?.description,
        };
      }
      const row = (count: number) => ({
        count,
        title: "Read workflow.yaml's schema",
        readOnly: true,
        description: DESCRIPTION,
      });
      // (a) red when the tool is not listed under a way (or for a limited key), loses its title or
      //     hint, its description's words change, or the per-way counts move; (b) prints each way's row.
      expect(rows).toStrictEqual({
        withheld: row(11),
        'asked, no forms': row(11),
        'asked, forms': row(12),
        permitted: row(12),
        'a read-only key': row(12),
      });
    },
    BUDGET,
  );
});

describe('CP-3a-ii check 4(e) — the caller limits', () => {
  it(
    'a --read-only key, a --workflows key and a key allowed it are served; a key allowed only list_workflows is refused with its tools sentence',
    async () => {
      const servedBy = async (limits: NonNullable<RealmMcpServerOptions['limits']>) => {
        const { call } = await connect({ limits });
        const r = await call('get_workflow_schema', { part: 'defs' });
        const body = bodyOf(r);
        return body['error_code'] === 'CALL_OUTSIDE_LIMITS'
          ? { refused: (body['errors'] as string[])[0] }
          : { status: body['status'], part: body['part'] };
      };
      const sentence = `Key 'lister' may not call get_workflow_schema: it may call only list_workflows. ${ASK}`;
      // (a) red when the reading annotation is dropped (the read-only row is refused), the tool names a
      //     workflow in NAMED_BY (the workflows row is refused), or the tools check is skipped for it
      //     (the lister row is served); (b) prints each key's row.
      expect({
        readOnly: await servedBy({ caller: 'dash', readOnly: true }),
        workflows: await servedBy({ caller: 'ci', workflows: [MINE.id] }),
        allowed: await servedBy({ caller: 'author', tools: ['get_workflow_schema'] }),
        lister: await servedBy({ caller: 'lister', tools: ['list_workflows'] }),
      }).toStrictEqual({
        readOnly: { status: 'ok', part: 'defs' },
        workflows: { status: 'ok', part: 'defs' },
        allowed: { status: 'ok', part: 'defs' },
        lister: { refused: sentence },
      });
    },
    BUDGET,
  );

  it(
    'a part outside the set is the SDK’s own refusal of a parameter outside the listed schema',
    async () => {
      const { client } = await connect();
      const r = (await client.callTool({
        name: 'get_workflow_schema',
        arguments: { part: 'steps' },
      })) as Result;
      // (a) red when the tool accepts a part outside the set, or answers it with a message of its
      //     own; (b) prints whether it is an error and its text's head.
      expect({ isError: r.isError, head: textOf(r).slice(0, 80) }).toStrictEqual({
        isError: true,
        head: expect.stringMatching(/^MCP error -32602: Input validation error: /) as unknown,
      });
    },
    BUDGET,
  );
});
