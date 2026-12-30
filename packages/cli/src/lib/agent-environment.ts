// agent-environment.ts — the environment a `realm agent` has once it is started in a folder: the one it is
// given, with the `.env` of that folder read into it. As a value: this process keeps its own.
import { dirname, join, resolve } from 'node:path';
import dotenv from 'dotenv';
import { realmHomePath } from '@sensigo/realm';

export type Environment = Readonly<Record<string, string | undefined>>;

export interface AgentEnvironment {
  env: Environment;
  /** The file that was read into it, whether or not it is there. */
  file: string;
}

/**
 * What `import 'dotenv/config'` leaves in a process that starts in `folder` with `given`: the same loader
 * and the same `DOTENV_CONFIG_…` settings. Nothing is printed.
 */
export function agentEnvironment(
  folder: string,
  given: Environment = process.env,
): AgentEnvironment {
  const path = given['DOTENV_CONFIG_PATH'] || '.env';
  const isHome = path.startsWith('~');
  const file = isHome ? join(dirname(realmHomePath()), path.slice(1)) : resolve(folder, path);
  // The loader prints when the environment, or the file, turns its messages on.
  const silent = { DOTENV_CONFIG_DEBUG: 'false', DOTENV_CONFIG_QUIET: 'true' };
  const env: Record<string, string> = { ...definedOf(given), ...silent };
  const encoding = given['DOTENV_CONFIG_ENCODING'];
  const options = {
    path: file,
    processEnv: env,
    quiet: true,
    // Any word turns it on, `false` too: so does the loader.
    override: Boolean(given['DOTENV_CONFIG_OVERRIDE']),
    ...(encoding ? { encoding } : {}),
  };
  try {
    dotenv.config(options);
  } catch {
    // A `.env.vault` that can't be opened: the agent would stop at it, and has no more than it was given.
  }
  return { env, file };
}

const definedOf = (env: Environment): Record<string, string> =>
  Object.fromEntries(
    Object.entries(env).filter((one): one is [string, string] => one[1] !== undefined),
  );
