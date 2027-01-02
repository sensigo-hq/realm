// settings-start.ts — the environment that realm was started with, and which `.env` is read at the start:
// only one that was named by its full path. Any other waits until the project is known (`settings-file.ts`).
// Imported before everything else, so it imports nothing of Realm.
import { createRequire } from 'node:module';
import { isAbsolute } from 'node:path';

export type Environment = Readonly<Record<string, string | undefined>>;

export interface Start {
  /** The environment as the program was given it. */
  shell: Environment;
  /** The folder it was started in. */
  folder: string;
  /** `DOTENV_CONFIG_PATH`, when it is not a full path. */
  path?: string;
}

let start: Start | undefined;

/** Called once, by the realm program itself. */
export function startSettings(): void {
  const path = process.env['DOTENV_CONFIG_PATH'];
  if (path && (isAbsolute(path) || path.startsWith('~'))) {
    createRequire(import.meta.url)('dotenv/config');
    return;
  }
  start = { shell: { ...process.env }, folder: process.cwd(), ...(path ? { path } : {}) };
}

/** `undefined` when a file was named by its full path, and in a program that is not realm: what is in the environment then counts. */
export const startOf = (): Start | undefined => start;
