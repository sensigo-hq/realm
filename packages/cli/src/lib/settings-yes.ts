// settings-yes.ts — the folders whose `.env` a person said yes or no to, in Realm's home: that file may, or may
// not, be used by the workflows in its folder and below from wherever they are started.
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { realmHomePath } from '@sensigo/realm';

/** What is kept of a folder. Without `env` it holds other answers, of a later Realm: they stay as they are. */
export interface Answer {
  env?: 'yes' | 'no';
  at?: string;
}

const NAME = 'trusted-folders.json';
const pathOf = (): string => join(realmHomePath(), NAME);
let isUnread = false;

/** Whether an answer can be kept: not beside a file that can't be read. */
export const canAnswer = (): boolean => !isUnread;

/** The answers by folder (its real path). A file that can't be read holds none, and that is said once. */
export function readAnswers(strict = false): Map<string, Answer> {
  let text: string;
  try {
    text = readFileSync(pathOf(), 'utf8');
  } catch (err) {
    if ((err as { code?: unknown }).code === 'ENOENT') return new Map();
    text = '';
  }
  try {
    const { format, folders } = JSON.parse(text) as { format: number; folders: object };
    const all = Object.entries(folders) as [string, Answer][];
    if (format === 1 && all.every(([, { env = 'no' }]) => env === 'yes' || env === 'no')) {
      return new Map(all);
    }
  } catch {
    // Said below.
  }
  const why = `${pathOf()} can't be read, so no .env has a yes`;
  // Writing over it would lose what it holds.
  if (strict) {
    const said = `${why}. Move that file away, then give your answers again.`;
    throw Object.assign(new Error(said), { code: 'SETTINGS_REFUSED' });
  }
  if (!isUnread) console.warn(`⚠ ${why}.`);
  isUnread = true;
  return new Map();
}

/** Records one answer for `folders` (real paths), or takes theirs back. */
export function writeAnswers(folders: readonly string[], env: Answer['env'] | undefined): void {
  const answers = readAnswers(true);
  for (const folder of folders) {
    const { env: _, at: _at, ...others } = answers.get(folder) ?? {};
    if (env !== undefined) answers.set(folder, { ...others, env, at: new Date().toISOString() });
    else if (Object.keys(others).length > 0) answers.set(folder, others);
    else answers.delete(folder);
  }
  mkdirSync(realmHomePath(), { recursive: true });
  const temp = join(realmHomePath(), `.${NAME}-${randomBytes(6).toString('hex')}.tmp`);
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try {
      const text = JSON.stringify({ format: 1, folders: Object.fromEntries(answers) }, null, 2);
      writeFileSync(fd, `${text}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, pathOf());
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
}
