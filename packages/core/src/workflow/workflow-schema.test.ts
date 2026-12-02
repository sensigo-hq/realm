// CP-3a-i B: the published JSON Schema of workflow.yaml, `docs/reference/workflow/workflow.schema.json`.
// `scripts/generate-workflow-schema.mjs` renders `workflowSchemaFile()` from the BUILT core; these
// cells hold the committed file to it and to the loader:
// (a) the committed file is the script's output, and a second run changes nothing ("cannot drift");
// (b) Ajv's 2020-12 class at `strict: true` compiles it;
// (c) every workflow file the repository tracks that the loader loads validates against it (and one
//     planted template file);
// (d) each refusal the lists express is refused by both the loader and the schema ("refuses a key
//     exactly where the loader refuses one");
// (e) where the schema must stay looser, both accept ("accepts every key and every word the loader
//     accepts"); and the one named exception: a value's type follows the field's documented type,
//     which the loader does not check everywhere (`id: 5` loads in Realm and fails the schema);
// (f) every key's description is its row in the docs' field tables, word for word, and every
//     description a key carries is such a row.
// A file the loader refuses in (c) is not asserted on: the schema may be looser.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { WorkflowError } from '../types/workflow-error.js';
import { prohibitedKeysFor } from './step-key-registry.js';
import {
  loadWorkflowFromFileWithDiagnostics,
  loadWorkflowFromStringWithDiagnostics,
} from './yaml-loader.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..', '..');
const SCRIPT = join(ROOT, 'scripts/generate-workflow-schema.mjs');
const FILE = join(ROOT, 'docs/reference/workflow/workflow.schema.json');
const FIXTURE = join(HERE, 'fixtures/workflow-schema/template-reference.yaml');
const REGENERATE = '`npm run build`, then `npm run docs:schema` (from the repository root)';
const BUDGET = 60_000;

type Json = Record<string, unknown>;
type Doc = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const committed = (): string => readFileSync(FILE, 'utf8');

let compiled: ReturnType<Ajv2020['compile']> | undefined;
/** The schema's verdict on a parsed file: 'valid', or 'invalid' with Ajv's first errors. */
function schemaOn(doc: unknown): { verdict: 'valid' | 'invalid'; why: string } {
  compiled ??= new Ajv2020({ strict: true, allErrors: true }).compile(
    JSON.parse(committed()) as Json,
  );
  if (compiled(doc)) return { verdict: 'valid', why: '' };
  const why = (compiled.errors ?? []).slice(0, 3).map((e) => `${e.instancePath} ${e.message}`);
  return { verdict: 'invalid', why: why.join('; ') };
}

/** The loader's verdict: 'refused' on a throw or a warning that counts as an error (validate,
 *  register and watch refuse those), else 'loads'. */
function loaderOn(load: () => { warnings: { severity: string; code: string }[] }): {
  verdict: 'loads' | 'refused';
  why: string;
} {
  try {
    const errors = load().warnings.filter((w) => w.severity === 'error');
    return errors.length > 0
      ? { verdict: 'refused', why: errors.map((w) => w.code).join(', ') }
      : { verdict: 'loads', why: '' };
  } catch (err) {
    if (err instanceof WorkflowError) return { verdict: 'refused', why: err.message.slice(0, 200) };
    throw err;
  }
}

/** Both verdicts on one parsed file, the loader reading it as YAML text. */
function bothOn(doc: Doc): { loader: string; schema: string; why: string } {
  const loader = loaderOn(() => loadWorkflowFromStringWithDiagnostics(yaml.dump(doc)));
  const schema = schemaOn(doc);
  return { loader: loader.verdict, schema: schema.verdict, why: `${loader.why} | ${schema.why}` };
}

// One valid file that holds every block the breaks below touch: it loads with no warning.
const BASE = `id: base
name: Base
version: 1
description: Every block the schema describes.
context_wrapper: xml
protocol: { quick_start: Start here., rules: [Be brief.] }
services:
  svc:
    adapter: http
    trust: engine_managed
    rate_limit: { requests_per_second: 2, burst: 4, max_retry_seconds: 30 }
trigger:
  type: webhook
  auth: { mode: shared_secret, header: x-token, secret_from: WEBHOOK_SECRET }
  filter: { all: [{ path: body.type, value: order-paid }] }
  dedup: { id_from: body.id, on_missing_id: skip }
templates:
  check:
    params: { topic: { required: true } }
    steps:
      ask: { description: 'Ask about {{ topic }}', execution: agent }
      note: { description: Note it, execution: agent, depends_on: ['{{ prefix }}_ask'] }
steps:
  fetch:
    description: Fetch the order.
    execution: auto
    uses_service: svc
    service_method: fetch
    timeout_seconds: 60
    retry: { max_attempts: 2, backoff: fixed }
  review:
    description: Review the order.
    execution: agent
    depends_on: [fetch]
    trigger_rule: all_success
    input_schema: { type: object }
    trace_schema: { type: array }
    trace_validation_mode: warn
    validation_exhaustion: { threshold: 3, mode: fail }
    on_model_failure: fail
    trust: human_confirmed
    gate: { choices: [approve, reject], timeout_seconds: 60, on_expiry: abort }
  check:
    description: Stop when the review was rejected.
    execution: guard
    depends_on: [review]
    abort_unless: "review.choice == 'approve'"
  spelling: { use_template: check, prefix: sp, params: { topic: grammar } }
  close:
    description: Close the order.
    execution: finalizer
    handler: notify
    on_outcome: [complete, fail]
`;
/** The base file with one change applied. */
function planted(change: (doc: Doc) => void): Doc {
  const doc = yaml.load(BASE) as Doc;
  change(doc);
  return doc;
}

/** A well-formed `remember:` block (the loader's own schema for it is embedded as it is). */
const REMEMBERED = { as: 'reviews', key: { order: 'context.resources.fetch.id' }, keep_days: 30 };

// (d): one break per refusal class the lists express. Each key is the word family or rule it
// breaks; the cell checks the word families listed are every family the file holds.
const PROHIBITED = {
  auto: 'agent_profile',
  agent: 'idempotent',
  guard: 'handler',
  finalizer: 'retry',
};
const WORDS: Record<string, (doc: Doc) => void> = {
  execution: (d) => (d.steps.review.execution = 'human'),
  trigger_rule: (d) => (d.steps.review.trigger_rule = 'most_success'),
  on_outcome: (d) => (d.steps.close.on_outcome = ['complete', 'later']),
  service_method: (d) => (d.steps.fetch.service_method = 'patch'),
  trust: (d) => (d.steps.review.trust = 'maybe'),
  context_wrapper: (d) => (d.context_wrapper = 'html'),
  trace_validation_mode: (d) => (d.steps.review.trace_validation_mode = 'loud'),
  on_model_failure: (d) => (d.steps.review.on_model_failure = 'retry'),
  structured_output: (d) => (d.steps.review.structured_output = 'loose'),
  backoff: (d) => (d.steps.fetch.retry.backoff = 'zigzag'),
  on_expiry: (d) => (d.steps.review.gate.on_expiry = 'later'),
  validation_exhaustion_mode: (d) => (d.steps.review.validation_exhaustion.mode = 'skip'),
};
const EMBEDDED_WORDS: Record<string, (doc: Doc) => void> = {
  'services trust': (d) => (d.services.svc.trust = 'maybe'),
  'trigger auth.mode': (d) => (d.trigger.auth.mode = 'oauth'),
  'trigger hmac algorithm': (d) =>
    (d.trigger.auth = { mode: 'hmac', secret_from: 'S', header: 'x-sig', algorithm: 'md5' }),
  'trigger hmac encoding': (d) =>
    (d.trigger.auth = { mode: 'hmac', secret_from: 'S', header: 'x-sig', encoding: 'base32' }),
  'trigger dedup.on_missing_id': (d) => (d.trigger.dedup.on_missing_id = 'ignore'),
};
const REFUSED: Record<string, (doc: Doc) => void> = {
  'an unknown key at the top': (d) => (d['colour'] = 'red'),
  'an unknown key on a step': (d) => (d.steps.review.colour = 'red'),
  'an x- key on a step': (d) => (d.steps.review['x-note'] = 'n'),
  ...Object.fromEntries(
    Object.entries(PROHIBITED).map(([kind, key]) => [
      `${key} on a ${kind} step (prohibited there)`,
      (d: Doc) => {
        const step = Object.values(d.steps as Record<string, Doc>).find(
          (s) => s.execution === kind,
        )!;
        step[key] = key === 'retry' ? { max_attempts: 2 } : key === 'idempotent' ? true : 'x';
      },
    ]),
  ),
  ...Object.fromEntries(Object.entries(WORDS).map(([k, f]) => [`a made-up word in ${k}`, f])),
  ...Object.fromEntries(
    Object.entries(EMBEDDED_WORDS).map(([k, f]) => [`a made-up word in ${k}`, f]),
  ),
  'a step without execution': (d) => delete d.steps.review.execution,
  'a file without id': (d) => delete d['id'],
  'a file without name': (d) => delete d['name'],
  'a file without version': (d) => delete d['version'],
  'a file without steps': (d) => delete d['steps'],
  'x-realm-note at the top (reserved)': (d) => (d['x-realm-note'] = 'n'),
  'x-Realm-Note at the top (reserved, in any case)': (d) => (d['x-Realm-Note'] = 'n'),
  'X-note at the top (not lowercase x-)': (d) => (d['X-note'] = 'n'),
  'a template entry without prefix': (d) => delete d.steps.spelling.prefix,
  'version as text': (d) => (d['version'] = '1'),
  'output_schema as text': (d) => (d.steps.review.output_schema = 'x'),
  'retry.max_attempts 0': (d) => (d.steps.fetch.retry.max_attempts = 0),
  'a filter condition without path or header, after the rewrite': (d) =>
    (d.trigger.filter = { value: 'order-paid' }),
  'an unknown key inside remember (the loader refuses it)': (d) =>
    (d.steps.review.remember = { ...REMEMBERED, ttl: 3 }),
};

// (e): where the schema must stay looser than a closed object, both accept.
const ACCEPTED: Record<string, (doc: Doc) => void> = {
  'an x- key at the top': (d) => (d['x-owner'] = 'payments'),
  'an unknown key inside retry (the loader warns)': (d) => (d.steps.fetch.retry.jitter = true),
  'an unknown key inside gate (the loader warns)': (d) => (d.steps.review.gate.colour = 'red'),
  'an unknown key inside validation_exhaustion (the loader warns)': (d) =>
    (d.steps.review.validation_exhaustion.colour = 'red'),
  'an extra key on a template entry (dropped, #651)': (d) => (d.steps.spelling.colour = 'red'),
  'an unused template whose step carries an unknown key (never read, #648)': (d) =>
    (d.templates.spare = {
      steps: { one: { description: 'd', execution: 'agent', colour: 'red' } },
    }),
  'an unused template without steps (never read, #648)': (d) =>
    (d.templates.empty = { params: {} }),
  'output_schema: true (a schema may be a boolean)': (d) => (d.steps.review.output_schema = true),
  'a filter written as one condition, without all': (d) =>
    (d.trigger.filter = { path: 'body.type', value: 'order-paid' }),
  'a well-formed remember block on an agent step': (d) =>
    (d.steps.review.remember = { ...REMEMBERED }),
};

// (f): the docs' field tables the descriptions come from — the page, the heading the table sits
// under (else any), the bold line right above it (else any) and its prose column — and where in the
// file the table's keys sit (paths to `properties` maps; `*` is every entry of a list). A row key
// `a.b` is key `b` inside key `a`.
const STEPS = 'properties/steps/additionalProperties/oneOf/*/properties';
const SERVICE = 'properties/services/additionalProperties/properties';
const TEMPLATES = '## `templates`';
const TABLES: {
  page: string;
  heading?: string;
  label?: string;
  column: string;
  at: string | string[];
  skip?: string[];
}[] = [
  { page: 'top-level-fields.md', column: 'What it holds', at: 'properties' },
  { page: 'top-level-fields.md', column: 'Effect', at: 'properties/protocol/properties' },
  {
    page: 'services-profiles-and-context.md',
    heading: '## `services`',
    column: 'What it holds',
    at: SERVICE,
  },
  {
    page: 'services-profiles-and-context.md',
    heading: '### `rate_limit`',
    column: 'What it does',
    at: `${SERVICE}/rate_limit/properties`,
  },
  {
    page: 'services-profiles-and-context.md',
    heading: '## `mcp_servers`',
    column: 'What it holds',
    at: 'properties/mcp_servers/items/properties',
  },
  {
    page: 'services-profiles-and-context.md',
    heading: TEMPLATES,
    label: '**In the template:**',
    column: 'What it holds',
    at: 'properties/templates/additionalProperties/properties',
  },
  // `use_template` carries its step-fields row (MA 1, 2026-11-26).
  {
    page: 'services-profiles-and-context.md',
    heading: TEMPLATES,
    label: '**In the entry that uses it:**',
    column: 'What it holds',
    at: STEPS,
    skip: ['use_template'],
  },
  {
    page: 'services-profiles-and-context.md',
    heading: '## `workflow_context`',
    column: 'What it holds',
    at: 'properties/workflow_context/additionalProperties/properties',
  },
  { page: 'step-fields.md', column: 'What it does', at: STEPS },
  { page: 'retry-and-timeouts.md', column: 'What it does', at: `${STEPS}/retry/properties` },
  { page: 'gates.md', column: 'What it does', at: `${STEPS}/gate/properties` },
  {
    page: 'agent-step-controls.md',
    heading: '## `validation_exhaustion`',
    column: 'What it does',
    at: `${STEPS}/validation_exhaustion/properties`,
  },
  {
    page: 'webhook-trigger.md',
    heading: '## The block',
    column: 'What it holds',
    at: 'properties/trigger/properties',
  },
  // A condition, written inside `all` or alone (the one-condition form).
  {
    page: 'webhook-trigger.md',
    heading: '## `filter`',
    column: 'Compares',
    at: [
      'properties/trigger/properties/filter/anyOf/0/properties/all/items/properties',
      'properties/trigger/properties/filter/anyOf/1/properties',
    ],
  },
  {
    page: 'webhook-trigger.md',
    heading: '## `dedup`',
    column: 'What it does',
    at: 'properties/trigger/properties/dedup/oneOf/*/properties',
  },
];

/** A table's rows, `{ key: prose cell }`, and its body lines that name no key. */
function tableRows(table: (typeof TABLES)[number]): {
  rows: Record<string, string>;
  bad: string[];
} {
  const lines = readFileSync(join(ROOT, 'docs/reference/workflow', table.page), 'utf8').split('\n');
  const cells = (line: string) =>
    line
      .replace(/^\|/, '')
      .replace(/\|\s*$/, '')
      .split(/(?<!\\)\|/)
      .map((c) => c.trim());
  const rows: Record<string, string> = {};
  const bad: string[] = [];
  let heading: string | undefined;
  let label: string | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^#{1,6} /.test(line)) [heading, label] = [line, undefined];
    else if (/^\*\*.*\*\*$/.test(line.trim())) label = line.trim();
    if (!line.startsWith('|') || !/^\|\s*-/.test(lines[i + 1] ?? '')) continue;
    const column = cells(line).indexOf(table.column);
    const chosen =
      column >= 0 &&
      (table.heading === undefined || heading === table.heading) &&
      (table.label === undefined || label === table.label);
    let j = i + 2;
    for (; j < lines.length && lines[j]!.startsWith('|'); j++) {
      if (!chosen) continue;
      const row = cells(lines[j]!);
      const key = /`([^`]+)`/.exec(row[0]!)?.[1];
      if (key === undefined || row[column] === undefined) bad.push(`${table.page}:${j + 1}`);
      else rows[key] = row[column]!;
    }
    i = j - 1;
    label = undefined;
  }
  return { rows, bad };
}

/** The maps a path names, each with its own path in the file. */
function mapsAt(node: unknown, parts: string[], path = ''): [string, Json][] {
  if (typeof node !== 'object' || node === null) return [];
  if (parts.length === 0) return [[path, node as Json]];
  const [head, ...rest] = parts;
  if (head === '*') {
    return Array.isArray(node) ? node.flatMap((n, i) => mapsAt(n, rest, `${path}/${i}`)) : [];
  }
  return mapsAt((node as Json)[head!], rest, `${path}/${head}`);
}

/** The path of every key in the file that carries a description. */
function describedKeys(node: unknown, path: string, out: string[]): string[] {
  if (Array.isArray(node)) node.forEach((n, i) => describedKeys(n, `${path}/${i}`, out));
  else if (typeof node === 'object' && node !== null) {
    for (const [k, v] of Object.entries(node)) {
      if (k !== 'properties' || typeof v !== 'object' || v === null) {
        describedKeys(v, `${path}/${k}`, out);
        continue;
      }
      for (const [key, shape] of Object.entries(v as Json)) {
        if (typeof (shape as Json)['description'] === 'string') {
          out.push(`${path}/properties/${key}`);
        }
        describedKeys(shape, `${path}/properties/${key}`, out);
      }
    }
  }
  return out;
}

/** Every workflow file the repository tracks (`git ls-files`, so nothing built or local-only). */
function corpus(): string[] {
  const listed = spawnSync('git', ['ls-files', '-z', '--', '*workflow.yaml'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  if (listed.status !== 0) throw new Error(`git ls-files failed: ${listed.stderr}`);
  return listed.stdout
    .split('\0')
    .filter((f) => f !== '')
    .map((f) => join(ROOT, f));
}

describe('CP-3a-i B — the published schema of workflow.yaml', () => {
  it(
    '(a) the committed file is the script output, and a second run changes nothing',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'realm-workflow-schema-'));
      try {
        const run = () =>
          spawnSync(process.execPath, [SCRIPT, '--out', dir], { cwd: ROOT, encoding: 'utf8' });
        const first = run();
        const once = readFileSync(join(dir, 'workflow.schema.json'), 'utf8');
        const second = run();
        const twice = readFileSync(join(dir, 'workflow.schema.json'), 'utf8');
        // Red when a key table, a word list, a shape or the script changes without regenerating;
        // prints the exit statuses, what the script said and how to regenerate.
        expect(
          { status: [first.status, second.status], equal: [once === committed(), twice === once] },
          `workflow.schema.json differs from the tree: regenerate with ${REGENERATE}\n${first.stderr}${second.stderr}`,
        ).toEqual({ status: [0, 0], equal: [true, true] });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    BUDGET,
  );

  it('(b) Ajv 2020-12 at strict compiles the committed file', () => {
    let problem = 'compiles';
    try {
      new Ajv2020({ strict: true }).compile(JSON.parse(committed()) as Json);
    } catch (err) {
      problem = err instanceof Error ? err.message : String(err);
    }
    expect(problem).toBe('compiles');
  });

  it(
    '(c) every tracked workflow file the loader loads, and the planted template file, validates',
    () => {
      const files = corpus();
      const under = (dir: string) => files.filter((f) => relative(ROOT, f).startsWith(dir)).length;
      const rows = [...files, FIXTURE].map((path) => ({
        file: relative(ROOT, path),
        loader: loaderOn(() => loadWorkflowFromFileWithDiagnostics(path)),
        schema: schemaOn(yaml.load(readFileSync(path, 'utf8'))),
      }));
      const wrong = rows
        .filter((r) => r.loader.verdict === 'loads' && r.schema.verdict !== 'valid')
        .map((r) => `${r.file}: ${r.schema.why}`);
      const fixture = rows.at(-1)!;
      // A wrong listing shows as a short corpus: at least the base's 34 files (9 examples, 22 cli
      // files), and the planted file must load (it is the only one that uses a template).
      expect({
        files: files.length >= 34,
        examples: under('examples/') >= 9,
        cli: under('packages/cli/') >= 22,
        fixture: [fixture.loader.verdict, fixture.schema.verdict],
        'loaded by Realm, refused by the schema': wrong,
      }).toEqual({
        files: true,
        examples: true,
        cli: true,
        fixture: ['loads', 'valid'],
        'loaded by Realm, refused by the schema': [],
      });
    },
    BUDGET,
  );

  it('(d) every refusal the lists express is refused by both, one break per class', () => {
    const defs = Object.keys((JSON.parse(committed()) as { $defs: Json }).$defs);
    for (const [kind, key] of Object.entries(PROHIBITED)) {
      expect(prohibitedKeysFor(kind as 'auto'), `${key} on ${kind}`).toContain(key);
    }
    const base = bothOn(planted(() => {}));
    const results = Object.fromEntries(
      Object.entries(REFUSED).map(([name, change]) => [name, bothOn(planted(change))]),
    );
    const notBoth = Object.entries(results)
      .filter(([, r]) => r.loader !== 'refused' || r.schema !== 'invalid')
      .map(([name, r]) => `${name}: loader ${r.loader}, schema ${r.schema} (${r.why})`);
    // Red when the builder drops a closure, the per-kind prohibition, a word list's closure, a
    // required list, a type rule or the `remember` block's own schema; prints each break both did
    // not refuse.
    expect({
      base: [base.loader, base.schema],
      families: Object.keys(WORDS).sort(),
      notBoth,
    }).toEqual({
      base: ['loads', 'valid'],
      families: defs.filter((d) => d !== 'json_schema').sort(),
      notBoth: [],
    });
  });

  it('(e) where the schema stays looser than a closed object, both accept', () => {
    const notBoth = Object.entries(ACCEPTED)
      .map(([name, change]) => [name, bothOn(planted(change))] as const)
      .filter(([, r]) => r.loader !== 'loads' || r.schema !== 'valid')
      .map(([name, r]) => `${name}: loader ${r.loader}, schema ${r.schema} (${r.why})`);
    // Red when the builder closes retry, gate, validation_exhaustion, the template entry or a
    // template's steps, drops the x- pattern, requires a template's steps, types a schema block as
    // an object only, drops the one-condition filter, or makes the `remember` block stricter than
    // the loader's; prints each that one of them refused.
    expect(notBoth).toEqual([]);
  });

  it("(e) the one named exception: a value's type the loader does not check (`id: 5`)", () => {
    const doc = planted((d) => (d['id'] = 5));
    const loader = loaderOn(() => loadWorkflowFromStringWithDiagnostics(yaml.dump(doc)));
    compiled ??= new Ajv2020({ strict: true, allErrors: true }).compile(
      JSON.parse(committed()) as Json,
    );
    compiled(doc);
    // Red when the schema stops typing `id` (then the docs sentence names a case that is not one),
    // or when the loader starts refusing it (then the sentence is out of date): rewrite it.
    expect({
      loader: loader.verdict,
      schema: (compiled.errors ?? []).map((e) => `${e.instancePath} ${e.message}`),
    }).toEqual({ loader: 'loads', schema: ['/id must be string'] });
  });

  it('(f) every property description is its docs row, word for word, and every row is carried', () => {
    const file = JSON.parse(committed()) as Json;
    const compared = new Set<string>();
    const found = { empty: [] as string[], bad: [] as string[], nowhere: [] as string[] };
    const unequal: string[] = [];
    for (const table of TABLES) {
      const { rows, bad } = tableRows(table);
      found.bad.push(...bad);
      const keys = Object.keys(rows).filter((k) => !table.skip?.includes(k));
      if (keys.length === 0) {
        found.empty.push(
          `${table.page} ${table.heading ?? ''} ${table.label ?? ''} ${table.column}`,
        );
      }
      const maps = [table.at].flat().flatMap((at) => mapsAt(file, at.split('/')));
      for (const key of keys) {
        const parts = key.split('.');
        let landed = 0;
        for (const [path, map] of maps) {
          const shape = parts
            .slice(1)
            .reduce<Json | undefined>(
              (s, p) => (s?.['properties'] as Json | undefined)?.[p] as Json | undefined,
              map[parts[0]!] as Json | undefined,
            );
          if (shape === undefined) continue;
          const at = `${path}/${parts.join('/properties/')}`;
          landed++;
          compared.add(at);
          if (shape['description'] !== rows[key]) {
            unequal.push(`${at}: ${JSON.stringify(shape['description'])}, the row: ${rows[key]}`);
          }
        }
        if (landed === 0) found.nowhere.push(`${table.page}: ${key}`);
      }
    }
    const unsourced = describedKeys(file, '', []).filter((p) => !compared.has(p));
    // Red when a description differs from its row or is missing (unequal), when a key carries a
    // description no row holds (unsourced), when a row's key is not in the file (nowhere), or when a
    // table moved or a row names no key (empty, bad); prints each, with the row to copy.
    expect({ ...found, unequal, unsourced }).toEqual({
      empty: [],
      bad: [],
      nowhere: [],
      unequal: [],
      unsourced: [],
    });
  });
});
