// Extension-code drift evidence types (issue #119) — pure data shapes carried on RunRecord.
//
// An ExtensionIdentityEntry records the identity of the project extension code that was in
// memory when a run executed: per-module entry hashes plus a versioned deterministic
// directory-tree fingerprint (dir_tree_v1). Core only defines and compares these shapes —
// identity is COMPUTED by the CLI (extension-identity.ts, pure fs+crypto) at module-load
// time, attached to the ExtensionRegistry, and appended to the run by the execution loop's
// lazy append-on-change site. Never a gate; advisory evidence only.

import type { RunRecord } from './run-record.js';

/**
 * One loaded extension module's identity.
 * @public
 */
export interface ExtensionIdentityModule {
  /** The authored path (workflow.yaml `extensions:` entry or the --extensions-module value). */
  declared: string;
  /** Absolute realpath-resolved module path that was imported. */
  resolved: string;
  /** sha256 hex of the entry module file's bytes at load time. */
  entry_hash: string;
  /** How the module was loaded. Descriptive metadata — not part of the drift comparison. */
  format: 'esm' | 'cjs' | 'ts-jiti';
}

/**
 * Versioned deterministic directory-tree fingerprint over the module roots.
 * @public
 */
export interface ExtensionIdentityTree {
  /** Deduped, sorted parent directories of the resolved entry modules. */
  roots: string[];
  /** The sweep rule string the fingerprint was computed under (governs recomputation). */
  rules: string;
  /** Number of files included in the fingerprint. */
  file_count: number;
  /** Total bytes of the included files. */
  total_bytes: number;
  /** sha256 hex over the sorted `relpath\0filehash` lines. */
  tree_hash: string;
  /** True when the sweep hit its caps — the fingerprint covers a deterministic prefix only. */
  truncated: boolean;
}

/**
 * Labeled advisory signals — each independently fail-soft; never part of the comparison.
 * @public
 */
export interface ExtensionIdentitySignals {
  /** `version` from the trust root's package.json, when readable. */
  package_version?: string;
  /** Commit hash from .git/HEAD (one ref-file dereference; no child processes), when readable. */
  git_head?: string;
}

/**
 * The project's lockfile, as an identity entry records it: its files and a sha256 over them, none
 * found, or unreadable.
 *
 * @remarks
 * `files` are the lockfiles' paths from the project's folder, with `/` separators, sorted. `sha256` is the sha256 of the lines `<path>\0<the file's sha256>` joined with `\n`. `none_found`:
 * no folder up to the repository's root holds one. `unreadable`: any of `files` cannot be read; it is
 * compared by its file names only. Added after version 0.50.0 (#828).
 * @public
 */
export type ExtensionIdentityLockfile =
  | { files: string[]; sha256: string }
  | { absent: 'none_found' }
  | { files: string[]; absent: 'unreadable' };

/**
 * One point-in-time identity of the extension code executing a run. Appended to
 * `RunRecord.extension_identity` on change (history, newest last). The shape is
 * load-bearing evidence — never collapsible to a boolean.
 * @public
 */
export interface ExtensionIdentityEntry {
  /** ISO timestamp of module-LOAD-time capture (what was in memory), not of the append. */
  captured_at: string;
  /** PID of the capturing process. */
  pid?: number;
  modules: ExtensionIdentityModule[];
  tree: ExtensionIdentityTree;
  signals?: ExtensionIdentitySignals;
  /** Coverage label of the sweep rules — never 'complete'. */
  coverage: 'dir_tree_v1';
  /**
   * Deployment-manifest identity: the manifest file's path and its raw-bytes sha256
   * (placeholders included — an edited binding IS drift; a rotated secret VALUE is not).
   * The manifest file never contributes a sweep root — only this content hash.
   */
  manifest?: {
    path: string;
    content_hash: string;
    /**
     * #729 PR-3 (D-12): sha256 of the canonical `secrets` block (its JSON with sorted keys) — what,
     * with the referenced secret names, decides the run's declared values. Absent on entries written
     * before this build (R28): those are judged by their recorded `secret_names` alone.
     */
    secrets_block_hash?: string;
  };
  /**
   * Secret NAMES referenced by the manifest at load time — never values or value hashes. A read
   * compares them (D-12): the run's declared part has changed when one is no longer referenced.
   */
  secret_names?: string[];
  /** Present when --extensions-module replaced the declared modules — omitting it would lie. */
  override_active?: true;
  /** Present when capture (or the extension load itself) failed — the failure is itself a record. */
  error?: string;
  /**
   * #828 unit 1 (PR B): the project's lockfile, read once per process before the project's code
   * first loaded. Written on every computed entry (not on one with `error`): a missing member means
   * the entry was written before this was recorded, or is of a kept copy's code, which today's
   * lockfile says nothing of; it is left out of the comparison.
   */
  lockfile?: ExtensionIdentityLockfile;
  /**
   * The name of this code, as `RunRecord.project_code` names the copy a run keeps. On an entry of code
   * that was loaded for a run with a copy, from the project's folder or from the copy; its paths are
   * the project's in either case. Added after version 0.51.0.
   */
  project_code?: string;
  /**
   * #729 PR-3 correction 5 (J-5, R48): `'start'` on the entry a program that loaded a project writes
   * when it CREATES the run, so a run that never executes a step still names its manifest. Absent
   * on every other entry — those an execution appends, and every entry written before this build.
   * Drift is judged from the other entries only.
   */
  origin?: 'start';
}

/**
 * #729 PR-3 correction 5 (J-5): the entry a creator writes at the run's creation — its loaded
 * registry's identity, marked `origin: 'start'` — or `undefined` when it loaded no project (S5:
 * none is made up). `captured_at` stays the load-time capture.
 */
export function startIdentityEntry(
  registry: { readonly identity?: ExtensionIdentityEntry | undefined } | undefined,
): ExtensionIdentityEntry | undefined {
  const identity = registry?.identity;
  return identity === undefined ? undefined : { ...identity, origin: 'start' };
}

/** J-5: the newest entry drift is judged from — the newest one that is not a start entry. */
export function lastExecutionIdentity(
  history: readonly ExtensionIdentityEntry[] | undefined,
): ExtensionIdentityEntry | undefined {
  if (history === undefined) return undefined;
  for (let i = history.length - 1; i >= 0; i--)
    if (history[i]!.origin !== 'start') return history[i];
  return undefined;
}

/**
 * #828 unit 1 (PR B): whether two recorded lockfiles differ. A member missing on either side (an
 * entry written before the lockfile was recorded, or one with `error`) leaves it out: false. Two
 * hashes differ when they are not equal; two `none_found` are the same; two `unreadable` are the same
 * when they name the same files; any other pair of shapes differs.
 */
export function extensionLockfileDiffers(
  a: ExtensionIdentityLockfile | undefined,
  b: ExtensionIdentityLockfile | undefined,
): boolean {
  if (a === undefined || b === undefined) return false;
  if ('sha256' in a && 'sha256' in b) return a.sha256 !== b.sha256;
  if ('absent' in a && 'absent' in b && a.absent === b.absent) {
    if (a.absent === 'none_found') return false;
    const af = 'files' in a ? a.files : [];
    const bf = 'files' in b ? b.files : [];
    return af.length !== bf.length || af.some((f, i) => f !== bf[i]);
  }
  return true;
}

/** Whether the run goes by the code it keeps, so that only a move brings it other code. */
export const keepsItsCode = (run: Pick<RunRecord, 'project_code' | 'definition'>): boolean =>
  run.project_code?.kept === true && run.definition?.follows !== true;

/**
 * Whether `identity` is of the code that `run` keeps a copy of: by the code's name, so wherever it was
 * loaded from. A run that follows the newest version keeps none: it runs today's.
 */
export function isRunsOwnCode(
  run: Pick<RunRecord, 'definition' | 'project_code'>,
  identity: ExtensionIdentityEntry,
): boolean {
  if (run.definition?.follows === true || run.project_code?.kept !== true) return false;
  return run.project_code.hash === identity.project_code;
}

/**
 * Whether `run` is to record `identity`, the code that runs its step now: its last entry is of other
 * code, or of another `realm.yaml` (its passwords' names are read from the newest entry).
 */
export function isIdentityToRecord(
  run: Pick<RunRecord, 'definition' | 'project_code' | 'extension_identity'>,
  identity: ExtensionIdentityEntry,
): boolean {
  const last = lastExecutionIdentity(run.extension_identity);
  if (last === undefined) return true;
  return isRunsOwnCode(run, last) && isRunsOwnCode(run, identity)
    ? last.manifest?.content_hash !== identity.manifest?.content_hash
    : extensionIdentityDiffers(last, identity);
}

/**
 * Returns true when two identity entries denote DIFFERENT extension code:
 * tree_hash, the per-module entry hashes (as an ordered resolved→hash list), the override flag, or
 * (#828 PR B) the lockfile differ. Signals, timestamps, and pid are advisory — never compared.
 */
export function extensionIdentityDiffers(
  a: ExtensionIdentityEntry,
  b: ExtensionIdentityEntry,
): boolean {
  if (a.tree.tree_hash !== b.tree.tree_hash) return true;
  if (extensionLockfileDiffers(a.lockfile, b.lockfile)) return true;
  if (a.manifest?.content_hash !== b.manifest?.content_hash) return true;
  if ((a.override_active === true) !== (b.override_active === true)) return true;
  if (a.modules.length !== b.modules.length) return true;
  const key = (m: ExtensionIdentityModule): string => `${m.resolved}\u0000${m.entry_hash}`;
  const aModules = a.modules.map(key).sort();
  const bModules = b.modules.map(key).sort();
  return aModules.some((line, i) => line !== bModules[i]);
}
