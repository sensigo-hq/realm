// code-source-words.ts — #828 unit 3a-i: the ONE composer of the phrase that says which code ran an
// attempt, from `codeSourceOf`'s answer. It returns the phrase, or nothing; each surface adds its own
// label (`realm run inspect`: `Code: ` under an attempt and `; code: ` on a `Failed:` line).
//
// A path or a name in the phrase is the record's text as stored; the surface prints it as it prints
// the same string elsewhere (inspect: plain text, as its extension-identity `module:` line).
import type { CodeSource } from '../types/code-source.js';
import type { codeSourceOf } from './code-source.js';

/** The first 12 hex characters of a recorded sha256 (the reader has checked it is 64). */
const short = (sha256: string): string => sha256.slice(0, 12);

/**
 * The lead and parenthesis for code that is not Realm's own, or Realm's catalog adapter that
 * replaced a built-in; `undefined` for Realm's own code that replaced nothing.
 */
function fromPhrase(from: CodeSource, replaces: boolean): string | undefined {
  switch (from.source) {
    case 'built_in':
      return undefined;
    case 'catalog':
      return replaces
        ? `Realm's catalog adapter '${from.use}', configured by the project`
        : undefined;
    case 'host_registered':
      return 'absent' in from
        ? 'code registered by the program hosting Realm (its code text could not be read)'
        : `code registered by the program hosting Realm (code text sha256 ${short(from.code_text_sha256)})`;
    case 'project': {
      let lead: string;
      let hashed: string;
      switch (from.via) {
        case 'manifest':
        case 'extensions_file':
          lead = `the project's ${from.declared}`;
          hashed = 'entry file sha256';
          break;
        case 'override_flag':
          lead = `the module ${from.declared} passed by --extensions-module`;
          hashed = 'entry file sha256';
          break;
        case 'host_stated':
          lead = `code the host states came from ${from.declared}`;
          hashed = "that file's sha256";
          break;
        default: {
          const unknownVia: never = from.via;
          void unknownVia;
          return undefined;
        }
      }
      return 'absent' in from
        ? `${lead} (its files could not be hashed)`
        : `${lead} (${hashed} ${short(from.entry_hash)})`;
    }
    default: {
      const unknownSource: never = from;
      void unknownSource;
      return undefined;
    }
  }
}

/**
 * Which code ran an attempt, as a phrase without a label, from `codeSourceOf`'s answer; `undefined`
 * when there is nothing to say: Realm's own code that replaced nothing, or an entry that is not a code
 * step's attempt (`not_a_code_entry`, `not_a_code_step`) or whose workflow is not at hand
 * (`definition_unavailable`).
 */
export function codeSourcePhrase(read: ReturnType<typeof codeSourceOf>): string | undefined {
  if ('absent_cause' in read) {
    const cause = read.absent_cause;
    switch (cause) {
      case 'predates_code_source':
        return 'not recorded — this entry was written before Realm recorded it, or by a store that did not keep it';
      case 'unreadable':
        return 'recorded in a form this version of Realm cannot read';
      case 'not_a_code_entry':
      case 'not_a_code_step':
      case 'definition_unavailable':
        return undefined;
      default: {
        const unknownCause: never = cause;
        void unknownCause;
        return undefined;
      }
    }
  }
  const { source } = read;
  if ('absent' in source) {
    return source.absent === 'not_registered'
      ? `nothing was registered as ${source.kind} '${source.name}'`
      : 'none: the attempt failed before any code was chosen';
  }
  const replaces = source.replaces_built_in === true;
  const lead = fromPhrase(source.from, replaces);
  if (lead === undefined) return undefined;
  return replaces ? `${lead}, in place of Realm's built-in ${source.kind} '${source.name}'` : lead;
}
