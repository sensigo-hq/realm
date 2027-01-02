// agent-environment.ts — the environment a `realm agent` has once `realm listen` has started it in a
// workflow's folder: the one it is given, with the `.env` files that count for that workflow read into it.
// As a value: this process keeps its own.
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { realmHomePath, type WorkflowDefinition } from '@sensigo/realm';
import { hideValuesOf, real, settingsFor, withSettings, type Settings } from './settings-file.js';
import { startOf, type Environment } from './settings-start.js';

export type { Environment };

export interface AgentEnvironment {
  env: Environment;
  /** The workflow folder's own file, whether or not it is there. */
  file: string;
  /** Absent when a file was named by its full path: then it counts as this process's own. */
  settings?: Settings;
}

export function agentEnvironment(definition: WorkflowDefinition): AgentEnvironment {
  const folder = definition.source_dir!;
  const start = startOf();
  const shell = start?.shell ?? process.env;
  const path = shell['DOTENV_CONFIG_PATH'];
  const isHome = path?.startsWith('~') === true;
  const file = isHome
    ? join(dirname(realmHomePath()), path.slice(1))
    : resolve(folder, path || '.env');
  if (path && (isHome || isAbsolute(path))) return { env: process.env, file };
  const its = { shell, folder: real(folder), ...(path ? { path } : {}) };
  // Another program than realm: the folder's own file, as that program's agent finds it.
  if (start === undefined) {
    return { env: withSettings(shell, settingsFor(definition, its, undefined, new Map())), file };
  }
  const settings = settingsFor(definition, its, start.folder);
  hideValuesOf(...settings.used, settings.unused);
  return { env: withSettings(shell, settings), file, settings };
}

/** The settings of the two vendors in `env`: what a client of theirs is made with. */
export const vendorSettings = (env: Environment): Environment =>
  Object.fromEntries(Object.entries(env).filter(([name]) => /^(ANTHROPIC|OPENAI)_/i.test(name)));

/** The environment in which listen itself asks about a workflow's models: the files that listen may use. */
export function listensEnvironment(definition: WorkflowDefinition): Environment | undefined {
  const start = startOf();
  return start && withSettings(start.shell, settingsFor(definition, start));
}
