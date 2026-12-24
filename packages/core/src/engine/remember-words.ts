// remember-words.ts — gap 3, unit 1b-ii: why a step with `remember:` remembered nothing, in words.
//
// The one table every surface reads (the reply's warning, `realm run inspect`, the drivers' lines).
// Total: a reason this version does not know, written by a later Realm or brought in by an import,
// gets its own words instead of a throw, so no view or reply breaks on it.
import type { NotRememberedReason } from '../types/run-record.js';

/**
 * The words per known reason (1a's, unchanged, and unit 2a's `key_too_large`). A key reason is a
 * tail after "its key", so that a stamp with no `key_name` drops the name.
 */
const NOT_REMEMBERED_WORDS: Readonly<Record<NotRememberedReason, string | { key: string }>> = {
  settled_by_default: 'it took its default answer',
  paths_unreadable: 'its paths could not be read',
  key_absent: { key: 'was not there' },
  key_null: { key: 'was null' },
  key_empty: { key: 'was empty' },
  key_not_text: { key: 'was not text or a number' },
  key_masked: { key: 'was a masked value' },
  key_too_large: { key: 'was over 1 KB' },
  value_too_large: 'what it would remember was over 32 KB',
};

/** The words for an attempt or an answer that is due a stamp and carries none (`remembered_absent`). */
const NO_STAMP_WORDS = {
  settled_by_expiry: 'its question expired',
  not_recorded: 'this entry has no record of it',
} as const;

/**
 * Why a step remembered nothing: a `not_remembered` stamp (its reason as stored, and the key part it
 * names), or the cause an entry that is due a stamp carries none.
 */
export type RememberedNothing =
  { not_remembered: string; key_name?: string } | keyof typeof NO_STAMP_WORDS;

/** A stored word as written; a terminal surface passes its escape instead. */
const asStored = (word: string): string => word;

/**
 * Why a step remembered nothing, in words (Words 1). `quote` renders each stored word (the key's
 * name, a reason this version does not know). Never throws.
 */
export function rememberedNothingWords(
  nothing: RememberedNothing,
  quote: (word: string) => string = asStored,
): string {
  if (typeof nothing === 'string') return NO_STAMP_WORDS[nothing];
  const reason = nothing.not_remembered;
  if (!Object.hasOwn(NOT_REMEMBERED_WORDS, reason)) {
    return `for a reason this version does not know ('${quote(reason)}')`;
  }
  const words = NOT_REMEMBERED_WORDS[reason as NotRememberedReason];
  if (typeof words === 'string') return words;
  const name = nothing.key_name;
  return name !== undefined ? `its key '${quote(name)}' ${words.key}` : `its key ${words.key}`;
}

/**
 * The sentence that says a step remembered nothing in `as` (Words 3): the reply's warning and the
 * line `realm agent`, `realm workflow run` and `realm run respond` print.
 */
export function rememberedNothingSentence(
  stepName: string,
  as: string,
  nothing: RememberedNothing,
  quote: (word: string) => string = asStored,
): string {
  return `Step '${stepName}' remembered nothing in '${quote(as)}': ${rememberedNothingWords(nothing, quote)}.`;
}
