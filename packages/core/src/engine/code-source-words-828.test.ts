// code-source-words-828.test.ts — #828 unit 3a-i (prompt feat-828-u3a-code-source-words.md rev 2.1,
// check 1): `codeSourcePhrase`, the one composer of the phrase that says which code ran an attempt,
// one cell per row of the prompt's Behaviour 1, read from `codeSourceOf`'s answer.
//
// The entries are the ones Realm writes: the real engine and registry over InMemoryStore, each source
// stated through `register` as the loader or a host states it. An absence no test path here makes is
// the writer's own shape, named at the cell. Names, paths and hashes are synthetic. Every assertion
// carries (1) the change that turns it red and (2) what it prints when it fails.
import { describe, it, expect } from 'vitest';
import { InMemoryStore } from '@sensigo/realm-testing';
import { executeStep } from './execution-loop.js';
import { codeSourceOf } from './code-source.js';
import { codeSourcePhrase } from './code-source-words.js';
import { ExtensionRegistry } from '../extensions/registry.js';
import { createDefaultRegistry } from '../extensions/default-registry.js';
import type { StepHandler } from '../extensions/step-handler.js';
import type { ServiceAdapter } from '../extensions/service-adapter.js';
import type { EvidenceSnapshot } from '../types/run-record.js';
import type { CodeSource, ProjectSource } from '../types/code-source.js';
import type { StepDefinition, WorkflowDefinition } from '../types/workflow-definition.js';

const ok = (id: string): StepHandler => ({ id, execute: async () => ({ data: { ok: true } }) });
const fetches = (id: string): ServiceAdapter =>
  ({
    id,
    fetch: async () => ({ status: 200, data: { fetched: true } }),
  }) as unknown as ServiceAdapter;
const HASH_A = 'a1b2c3d4e5f6'.repeat(5) + 'abcd';
const HASH_B = '0123456789abcdef'.repeat(4);
const REPLACED = ", in place of Realm's built-in handler 'check_quotes'";

const auto = (extra: Partial<StepDefinition>): StepDefinition => ({
  description: 'S.',
  execution: 'auto',
  depends_on: [],
  ...extra,
});

function wf(
  steps: Record<string, StepDefinition>,
  services?: WorkflowDefinition['services'],
): WorkflowDefinition {
  return {
    id: `csw-828-${Math.random().toString(36).slice(2)}`,
    name: 'Code source words',
    version: 1,
    steps,
    ...(services !== undefined ? { services } : {}),
  };
}

/** Runs step `s` once; returns its one stored entry. */
async function entryOf(def: WorkflowDefinition, registry?: unknown): Promise<EvidenceSnapshot> {
  const store = new InMemoryStore();
  const { record } = await store.create({ workflowId: def.id, workflowVersion: 1, params: {} });
  await executeStep(store, def, {
    runId: record.id,
    command: 's',
    input: {},
    dispatcher: async () => ({ dispatched: true }),
    ...(registry !== undefined ? { registry: registry as ExtensionRegistry } : {}),
  });
  const entries = (await store.get(record.id)).record.evidence.filter((e) => e.step_id === 's');
  if (entries.length !== 1) throw new Error(`fixture: ${entries.length} entries`);
  return entries[0]!;
}

/** The phrase for a handler step `s` running `name` from a registry stating `source` for it. */
async function phraseFor(name: string, source?: CodeSource): Promise<string | undefined> {
  const registry = createDefaultRegistry();
  registry.register('handler', name, ok(name), ...(source !== undefined ? [source] : []));
  const def = wf({ s: auto({ handler: name }) });
  return codeSourcePhrase(codeSourceOf(await entryOf(def, registry), def));
}

/** The phrase for a handler step `s` whose entry the writer recorded as `entry` (its field kept). */
function phraseOfEntry(entry: EvidenceSnapshot, def: WorkflowDefinition | undefined) {
  return codeSourcePhrase(codeSourceOf(entry, def));
}

const project = (via: ProjectSource['via'], declared: string): ProjectSource => ({
  source: 'project',
  declared,
  via,
  entry_hash: HASH_A,
  folder_tree_hash: HASH_B,
});

describe('#828 unit 3a-i check 1 — the composer, one cell per row of Behaviour 1', () => {
  // (1) red when the manifest or extensions-file lead, the fingerprint's words or its 12 characters
  //     change, or the replacement suffix is dropped or added where nothing was replaced; (2) prints
  //     the four phrases.
  it("project, via manifest and extensions_file: the project's module and its entry file's sha256", async () => {
    expect([
      await phraseFor('h', project('manifest', './lib/h.mjs#makeH')),
      await phraseFor('check_quotes', project('manifest', './lib/h.mjs#makeH')),
      await phraseFor('h', project('extensions_file', './ext/h.mjs')),
      await phraseFor('check_quotes', project('extensions_file', './ext/h.mjs')),
    ]).toEqual([
      "the project's ./lib/h.mjs#makeH (entry file sha256 a1b2c3d4e5f6)",
      `the project's ./lib/h.mjs#makeH (entry file sha256 a1b2c3d4e5f6)${REPLACED}`,
      "the project's ./ext/h.mjs (entry file sha256 a1b2c3d4e5f6)",
      `the project's ./ext/h.mjs (entry file sha256 a1b2c3d4e5f6)${REPLACED}`,
    ]);
  });

  // (1) red when the override's lead changes or says "the project's"; (2) prints both phrases.
  it('project, via override_flag: the module passed by --extensions-module', async () => {
    expect([
      await phraseFor('h', project('override_flag', '/srv/shop/ext/h.mjs')),
      await phraseFor('check_quotes', project('override_flag', '/srv/shop/ext/h.mjs')),
    ]).toEqual([
      'the module /srv/shop/ext/h.mjs passed by --extensions-module (entry file sha256 a1b2c3d4e5f6)',
      `the module /srv/shop/ext/h.mjs passed by --extensions-module (entry file sha256 a1b2c3d4e5f6)${REPLACED}`,
    ]);
  });

  // (1) red when the host-stated lead or "that file's sha256" changes; (2) prints both phrases.
  it('project, via host_stated: code the host states came from a file, with that file’s sha256', async () => {
    expect([
      await phraseFor('h', project('host_stated', '/srv/shop/h.mjs')),
      await phraseFor('check_quotes', project('host_stated', '/srv/shop/h.mjs')),
    ]).toEqual([
      "code the host states came from /srv/shop/h.mjs (that file's sha256 a1b2c3d4e5f6)",
      `code the host states came from /srv/shop/h.mjs (that file's sha256 a1b2c3d4e5f6)${REPLACED}`,
    ]);
  });

  // (1) red when a project whose files could not be hashed keeps a sha256 parenthesis, loses its
  //     via's lead, or the parenthesis changes; (2) prints the five phrases.
  it("project, hashes_unavailable: each via's lead, then (its files could not be hashed)", async () => {
    const unhashed = (via: ProjectSource['via'], declared: string): ProjectSource => ({
      source: 'project',
      declared,
      via,
      absent: 'hashes_unavailable',
    });
    expect([
      await phraseFor('h', unhashed('manifest', './lib/h.mjs#makeH')),
      await phraseFor('h', unhashed('extensions_file', './ext/h.mjs')),
      await phraseFor('h', unhashed('override_flag', '/srv/shop/ext/h.mjs')),
      await phraseFor('h', unhashed('host_stated', '/srv/shop/h.mjs')),
      await phraseFor('check_quotes', unhashed('extensions_file', './ext/h.mjs')),
    ]).toEqual([
      "the project's ./lib/h.mjs#makeH (its files could not be hashed)",
      "the project's ./ext/h.mjs (its files could not be hashed)",
      'the module /srv/shop/ext/h.mjs passed by --extensions-module (its files could not be hashed)',
      'code the host states came from /srv/shop/h.mjs (its files could not be hashed)',
      `the project's ./ext/h.mjs (its files could not be hashed)${REPLACED}`,
    ]);
  });

  // (1) red when a host's code loses "code registered by the program hosting Realm" or its code
  //     text's 12 characters; (2) prints both phrases beside the recorded fingerprints.
  it("host_registered: code registered by the program hosting Realm, with its code text's sha256", async () => {
    const registry = createDefaultRegistry();
    registry.register('handler', 'h', ok('h'));
    registry.register('handler', 'check_quotes', ok('check_quotes'));
    const plain = wf({ s: auto({ handler: 'h' }) });
    const replacing = wf({ s: auto({ handler: 'check_quotes' }) });
    const entries = [await entryOf(plain, registry), await entryOf(replacing, registry)];
    const shas = entries.map((e) => {
      const field = e.code_source as { from?: { code_text_sha256?: string } } | undefined;
      return field?.from?.code_text_sha256 ?? 'no fingerprint';
    });
    expect({
      shas: shas.map((s) => /^[0-9a-f]{64}$/.test(s)),
      phrases: [phraseOfEntry(entries[0]!, plain), phraseOfEntry(entries[1]!, replacing)],
    }).toEqual({
      shas: [true, true],
      phrases: [
        `code registered by the program hosting Realm (code text sha256 ${shas[0]!.slice(0, 12)})`,
        `code registered by the program hosting Realm (code text sha256 ${shas[1]!.slice(0, 12)})${REPLACED}`,
      ],
    });
  });

  // (1) red when a host's unreadable code text keeps a sha256 parenthesis or its words change;
  //     (2) prints both phrases.
  it('host_registered, code_text_unavailable: its code text could not be read', async () => {
    const bound = (id: string): StepHandler => {
      const execute = async function (this: unknown) {
        return { data: { ok: true } };
      };
      return { id, execute: execute.bind(null) };
    };
    const registry = createDefaultRegistry();
    registry.register('handler', 'h', bound('h'));
    registry.register('handler', 'check_quotes', bound('check_quotes'));
    const plain = wf({ s: auto({ handler: 'h' }) });
    const replacing = wf({ s: auto({ handler: 'check_quotes' }) });
    expect([
      phraseOfEntry(await entryOf(plain, registry), plain),
      phraseOfEntry(await entryOf(replacing, registry), replacing),
    ]).toEqual([
      'code registered by the program hosting Realm (its code text could not be read)',
      `code registered by the program hosting Realm (its code text could not be read)${REPLACED}`,
    ]);
  });

  /** An adapter step through service `files`, whose adapter `adapter` the manifest built from `use`. */
  async function catalogPhrase(adapter: string, use: string): Promise<string | undefined> {
    const registry = createDefaultRegistry();
    registry.register('adapter', adapter, fetches(adapter), { source: 'catalog', use });
    const def = wf(
      { s: auto({ uses_service: 'files' }) },
      { files: { adapter, trust: 'engine_delivered' } },
    );
    return phraseOfEntry(await entryOf(def, registry), def);
  }

  // (1) red when a catalog adapter that replaced a built-in loses its phrase or suffix, or one that
  //     replaced nothing (under the built-in's own name, or another name) prints a line; (2) prints the
  //     three answers.
  it("catalog: Realm's catalog adapter, configured by the project, only when it replaced a built-in", async () => {
    expect([
      await catalogPhrase('filesystem', 'http'),
      await catalogPhrase('filesystem', 'filesystem'),
      await catalogPhrase('files', 'filesystem'),
    ]).toEqual([
      "Realm's catalog adapter 'http', configured by the project, in place of Realm's built-in adapter 'filesystem'",
      undefined,
      undefined,
    ]);
  });

  // (1) red when Realm's own code prints a line, a built-in recorded (by no writer today) as
  //     replacing a built-in included; (2) prints the answers.
  it("built_in: nothing, Realm's own code", async () => {
    const def = wf({ s: auto({ handler: 'check_quotes' }) });
    const entry = await entryOf(def);
    // The type allows `replaces_built_in: true` beside `built_in` (828-RD2D-04); no writer writes it.
    const contradictory: EvidenceSnapshot = {
      ...entry,
      code_source: {
        kind: 'handler',
        name: 'check_quotes',
        from: { source: 'built_in' },
        replaces_built_in: true,
      },
    };
    expect({
      from: (entry.code_source as { from?: { source?: string } } | undefined)?.from?.source,
      phrases: [phraseOfEntry(entry, def), phraseOfEntry(contradictory, def)],
    }).toEqual({ from: 'built_in', phrases: [undefined, undefined] });
  });

  // (1) red when not_registered prints no line, another tense, or not the kind and name looked up;
  //     (2) prints both phrases.
  it("not_registered: nothing was registered as <kind> '<name>'", async () => {
    const handler = wf({ s: auto({ handler: 'nobody' }) });
    const adapter = wf(
      { s: auto({ uses_service: 'svc' }) },
      { svc: { adapter: 'nobody_adapter', trust: 'engine_delivered' } },
    );
    expect([
      phraseOfEntry(await entryOf(handler, new ExtensionRegistry()), handler),
      phraseOfEntry(await entryOf(adapter, new ExtensionRegistry()), adapter),
    ]).toEqual([
      "nothing was registered as handler 'nobody'",
      "nothing was registered as adapter 'nobody_adapter'",
    ]);
  });

  // (1) red when not_looked_up prints no line or other words, with or without the name it records;
  //     (2) prints both phrases.
  it('not_looked_up: none: the attempt failed before any code was chosen', async () => {
    const limits = createDefaultRegistry();
    const throwing = {
      getHandler: () => {
        throw new Error('registry down');
      },
      getAdapter: () => undefined,
      getOrCreateRateLimiter: limits.getOrCreateRateLimiter.bind(limits),
      has: () => true,
    };
    const named = wf({ s: auto({ handler: 'h' }) });
    const unnamed = wf({ s: auto({ uses_service: 'svc' }) });
    const entries = [
      await entryOf(named, throwing),
      await entryOf(unnamed, new ExtensionRegistry()),
    ];
    expect({
      forms: entries.map((e) => e.code_source),
      phrases: [phraseOfEntry(entries[0]!, named), phraseOfEntry(entries[1]!, unnamed)],
    }).toEqual({
      forms: [
        { absent: 'not_looked_up', kind: 'handler', name: 'h' },
        { absent: 'not_looked_up', kind: 'adapter', service: 'svc' },
      ],
      phrases: [
        'none: the attempt failed before any code was chosen',
        'none: the attempt failed before any code was chosen',
      ],
    });
  });

  // (1) red when an entry with no field on a code step prints no line, or names only one of its two
  //     causes (an older Realm, or a store that did not keep it); (2) prints the phrase.
  it('predates_code_source: not recorded, by an older Realm or a store that did not keep it', async () => {
    const registry = new ExtensionRegistry();
    registry.register('handler', 'h', ok('h'));
    const def = wf({ s: auto({ handler: 'h' }) });
    const { code_source: _field, ...old } = await entryOf(def, registry);
    expect({ read: codeSourceOf(old, def), phrase: phraseOfEntry(old, def) }).toEqual({
      read: { absent_cause: 'predates_code_source' },
      phrase:
        'not recorded — this entry was written before Realm recorded it, or by a store that did not keep it',
    });
  });

  // (1) red when a field this Realm cannot read prints no line or other words; (2) prints the phrase.
  it('unreadable: recorded in a form this version of Realm cannot read', async () => {
    const registry = new ExtensionRegistry();
    registry.register('handler', 'h', ok('h'));
    const def = wf({ s: auto({ handler: 'h' }) });
    const entry = await entryOf(def, registry);
    // A newer Realm's member: the writer's shape plus one member this Realm does not declare.
    const newer = {
      ...entry,
      code_source: { ...(entry.code_source as object), signed_by: 'a later Realm' },
    } as unknown as EvidenceSnapshot;
    expect({ read: codeSourceOf(newer, def), phrase: phraseOfEntry(newer, def) }).toEqual({
      read: { absent_cause: 'unreadable' },
      phrase: 'recorded in a form this version of Realm cannot read',
    });
  });

  // (1) red when an entry no code made, a step that runs no code, or an entry read without its
  //     workflow prints a line; (2) prints each cause and its answer.
  it('not_a_code_entry, not_a_code_step, definition_unavailable: nothing', async () => {
    const registry = new ExtensionRegistry();
    registry.register('handler', 'h', ok('h'));
    const def = wf({ s: auto({ handler: 'h' }) });
    const { code_source: _field, ...old } = await entryOf(def, registry);
    // A gate's answer: the writer's own marker (`kind: 'gate_response'`, settlement.ts).
    const answer: EvidenceSnapshot = { ...old, kind: 'gate_response' };
    const agent = wf({ s: { description: 'A.', execution: 'agent', depends_on: [] } });
    const reads = [
      [answer, def],
      [old, agent],
      [old, undefined],
    ] as const;
    expect(
      reads.map(([entry, d]) => ({
        read: codeSourceOf(entry, d),
        phrase: phraseOfEntry(entry, d),
      })),
    ).toEqual([
      { read: { absent_cause: 'not_a_code_entry' }, phrase: undefined },
      { read: { absent_cause: 'not_a_code_step' }, phrase: undefined },
      { read: { absent_cause: 'definition_unavailable' }, phrase: undefined },
    ]);
  });
});
