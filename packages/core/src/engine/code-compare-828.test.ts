// #828 unit 3c — `compareCodeSources`: each member of the "different code" condition has a case that
// fails without it (check 5's small cases), and the sides it must not judge. Each assertion names
// (1) the change that turns it red and (2) prints the comparison.
import { describe, expect, it } from 'vitest';
import { compareCodeSources, type CodeRead } from './code-compare.js';

const HASH = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);

const project = (over: Record<string, unknown> = {}): CodeRead =>
  ({
    source: {
      kind: 'handler',
      name: 'check_quotes',
      from: {
        source: 'project',
        declared: './ext/a.mjs',
        via: 'manifest',
        entry_hash: HASH,
        folder_tree_hash: HASH,
        ...over,
      },
    },
  }) as CodeRead;

const coded = (kind: 'handler' | 'adapter', name: string, from: object): CodeRead =>
  ({ source: { kind, name, from } }) as CodeRead;

const host = (sha: string): CodeRead =>
  coded('handler', 'h', { source: 'host_registered', code_text_sha256: sha });
const catalog = (use: string): CodeRead => coded('adapter', 'a', { source: 'catalog', use });

describe('compareCodeSources — what counts as different code', () => {
  it('each member alone makes the two different; the kind and name say so as `renamed`', () => {
    // (1) red when a member leaves the condition; (2) prints each comparison.
    expect({
      kind: compareCodeSources(
        coded('handler', 'n', { source: 'built_in' }),
        coded('adapter', 'n', { source: 'built_in' }),
      ),
      name: compareCodeSources(
        coded('handler', 'n', { source: 'built_in' }),
        coded('handler', 'm', { source: 'built_in' }),
      ),
      source: compareCodeSources(
        coded('handler', 'check_quotes', { source: 'built_in' }),
        project(),
      ),
      use: compareCodeSources(catalog('http'), catalog('mysql')),
      entry: compareCodeSources(project(), project({ entry_hash: OTHER })),
      codeText: compareCodeSources(host(HASH), host(OTHER)),
    }).toEqual({
      kind: { kind: 'different', renamed: true },
      name: { kind: 'different', renamed: true },
      source: { kind: 'different', renamed: false },
      use: { kind: 'different', renamed: false },
      entry: { kind: 'different', renamed: false },
      codeText: { kind: 'different', renamed: false },
    });
  });

  it('the same code declared at another path, a fingerprint missing on a side and a flipped flag are not differences', () => {
    const unread = coded('handler', 'check_quotes', {
      source: 'project',
      declared: './ext/a.mjs',
      via: 'manifest',
      absent: 'hashes_unavailable',
    });
    const flagged = {
      source: { ...(project() as { source: object }).source, replaces_built_in: true },
    } as CodeRead;
    // (1) red when `declared`, `via` or `replaces_built_in` is compared, or a missing fingerprint
    //     counts as a difference; (2) prints each comparison.
    expect({
      path: compareCodeSources(project(), project({ declared: '/other/a.mjs' })),
      via: compareCodeSources(project(), project({ via: 'override_flag' })),
      flag: compareCodeSources(project(), flagged),
      unread: compareCodeSources(project(), unread),
    }).toEqual({
      path: { kind: 'same' },
      via: { kind: 'same' },
      flag: { kind: 'same' },
      unread: { kind: 'not_compared', reason: 'files_unread', a: false, b: true },
    });
  });

  it('a side that cannot be read, ran no code or has no record', () => {
    const cause = (absent_cause: string): CodeRead => ({ absent_cause }) as CodeRead;
    const none = { source: { absent: 'not_registered', kind: 'handler', name: 'h' } } as CodeRead;
    // (1) red when `unreadable` is not judged first, or two unknown sides are reported; (2) prints.
    expect({
      unreadableFirst: compareCodeSources(cause('unreadable'), none),
      noCode: compareCodeSources(none, project()),
      agent: compareCodeSources(cause('not_a_code_step'), project()),
      bothUnknown: compareCodeSources(
        cause('definition_unavailable'),
        cause('definition_unavailable'),
      ),
      older: compareCodeSources(cause('predates_code_source'), cause('predates_code_source')),
    }).toEqual({
      unreadableFirst: { kind: 'not_compared', reason: 'unreadable', a: true, b: false },
      noCode: { kind: 'silent' },
      agent: { kind: 'silent' },
      bothUnknown: { kind: 'silent' },
      older: { kind: 'not_compared', reason: 'not_recorded', a: true, b: true },
    });
  });
});
