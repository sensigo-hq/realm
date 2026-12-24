// code-compare.ts — #828 unit 3c: whether two evidence entries of one step were made by the same code,
// for `realm run diff`. It compares only what the record holds (`codeSourceOf`'s answer) and reads no
// file. Never compared: `declared`, `via`, `service`, `realm_version` and `replaces_built_in` (a newer
// Realm that adds a built-in of that name flips the flag while the code is the same).
import type { StepCodeSource } from '../types/code-source.js';
import type { codeSourceOf } from './code-source.js';

/** One side's read: `codeSourceOf`'s answer for the step's last entry some code could have made. */
export type CodeRead = ReturnType<typeof codeSourceOf>;

/** Why two entries' code was not compared. */
export type CodeNotComparedReason = 'unreadable' | 'not_recorded' | 'files_unread';

/**
 * How the two entries' code compares. `silent`: nothing to say (no code ran, or nothing tells a code
 * step from an agent step). `renamed` on `different`: the kind or the name differs. `a` and `b` on
 * `not_compared` say which side the reason holds for.
 */
export type CodeComparison =
  | { kind: 'same' }
  | { kind: 'silent' }
  | { kind: 'different'; renamed: boolean }
  | { kind: 'folder_differs'; entry_hash: string }
  | { kind: 'not_compared'; reason: CodeNotComparedReason; a: boolean; b: boolean };

type Chosen = Extract<StepCodeSource, { from: unknown }>;

const chosenOf = (read: CodeRead): Chosen | undefined =>
  'source' in read && !('absent' in read.source) ? read.source : undefined;

/** A side that says no code ran, or that the step runs none. */
const ranNothing = (read: CodeRead): boolean =>
  'source' in read ? 'absent' in read.source : read.absent_cause === 'not_a_code_step';

const causeIs = (read: CodeRead, cause: string): boolean =>
  'absent_cause' in read && read.absent_cause === cause;

/** The member `key` of a chosen code's `from`, when it holds one. */
const fromMember = (chosen: Chosen, key: string): string | undefined =>
  (chosen.from as unknown as Record<string, string | undefined>)[key];

/** Two members differ only when both sides hold them: a missing fingerprint is not a difference. */
const differ = (a: Chosen, b: Chosen, key: string): boolean => {
  const [left, right] = [fromMember(a, key), fromMember(b, key)];
  return left !== undefined && right !== undefined && left !== right;
};

/**
 * Compares the code two entries record. `unreadable` is judged first, then a side that ran no code,
 * then the rest.
 * @internal
 */
export function compareCodeSources(a: CodeRead, b: CodeRead): CodeComparison {
  const notCompared = (reason: CodeNotComparedReason, x: boolean, y: boolean): CodeComparison => ({
    kind: 'not_compared',
    reason,
    a: x,
    b: y,
  });
  const aUnreadable = causeIs(a, 'unreadable');
  const bUnreadable = causeIs(b, 'unreadable');
  if (aUnreadable || bUnreadable) return notCompared('unreadable', aUnreadable, bUnreadable);
  if (ranNothing(a) || ranNothing(b)) return { kind: 'silent' };
  const left = chosenOf(a);
  const right = chosenOf(b);
  if (left === undefined || right === undefined) {
    // What is left is `predates_code_source` or `definition_unavailable`. Two sides of the latter
    // alone say nothing: nothing tells a code step from an agent step.
    if (causeIs(a, 'definition_unavailable') && causeIs(b, 'definition_unavailable')) {
      return { kind: 'silent' };
    }
    return notCompared('not_recorded', left === undefined, right === undefined);
  }
  const renamed = left.kind !== right.kind || left.name !== right.name;
  if (
    renamed ||
    left.from.source !== right.from.source ||
    differ(left, right, 'use') ||
    differ(left, right, 'entry_hash') ||
    differ(left, right, 'code_text_sha256')
  ) {
    return { kind: 'different', renamed };
  }
  if (differ(left, right, 'folder_tree_hash')) {
    return { kind: 'folder_differs', entry_hash: fromMember(left, 'entry_hash')! };
  }
  const aUnread = 'absent' in left.from;
  const bUnread = 'absent' in right.from;
  if (aUnread || bUnread) return notCompared('files_unread', aUnread, bUnread);
  return { kind: 'same' };
}
