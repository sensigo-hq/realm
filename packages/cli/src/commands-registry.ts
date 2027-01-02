// commands-registry.ts — exports all CLI commands grouped by category.
// Consumed by @sensigo/realm-cli itself and by realm-cloud/packages/cli-cloud,
// which adds cloud-specific commands on top.
import { validateCommand } from './commands/validate.js';
import { registerCommand } from './commands/register.js';
import { runCommand } from './commands/run.js';
import { resumeCommand } from './commands/resume.js';
import { abandonCommand } from './commands/abandon.js';
import { reclaimCommand } from './commands/reclaim.js';
import { cleanupCommand } from './commands/cleanup.js';
import { purgeCommand } from './commands/purge.js';
import { exportCommand } from './commands/export.js';
import { attemptsCommand } from './commands/attempts.js';
import { drainCommand } from './commands/drain.js';
import { runMoveCommand } from './commands/run-move.js';
import { respondCommand } from './commands/respond.js';
import { runAdvanceCommand } from './commands/run-advance.js';
import { inspectCommand } from './commands/inspect.js';
import { replayCommand } from './commands/replay.js';
import { diffCommand } from './commands/diff.js';
import { initCommand } from './commands/init.js';
import { testCommand } from './commands/test.js';
import { watchCommand } from './commands/watch.js';
import { workflowListCommand } from './commands/workflow-list.js';
// CP-3a-ii: `realm workflow schema`, the installed version's schema of workflow.yaml.
import { workflowSchemaCommand } from './commands/workflow-schema.js';
import { listCommand } from './commands/list.js';
import { mcpCommand } from './commands/mcp.js';
import { makeServeCommand, serveCommand } from './commands/serve.js';
// issue #367 (part 3): `realm run migrate`, run-scoped.
import { runMigrateCommand } from './commands/run-migrate.js';
import { runImportCommand } from './commands/run-import.js';
import { agentCommand } from './commands/agent.js';
import { webhookCommand } from './commands/webhook.js';
import { listenCommand } from './commands/listen.js';
import { dbBackupCommand } from './commands/db-backup.js';
import { dbMigrateCommand } from './commands/db-migrate.js';
import { dbCheckCommand } from './commands/db-check.js';
import { dbRestoreCommand } from './commands/db-restore.js';
import { rollbackCommand } from './commands/rollback.js';
import { trustCommandLine } from './commands/trust.js';
import { callbackKeyCommand } from './commands/callback-key.js';
import { memoryForgetCommand } from './commands/memory-forget.js';
import { memoryListCommand, memoryPurgeCommand } from './commands/memory.js';
import { setClockErrorSink } from '@sensigo/realm';
import { Command } from 'commander';
import { VERSION } from './version.js';
import { attachWriterHook } from './output/writer.js';
import { attachOptionValueGuard } from './lib/option-value-guard.js';

export { attachWriterHook, writerHook } from './output/writer.js';
// issue #920: the guard that refuses a flag-like word as the value of an option that would swallow it;
// exported beside the writer's hook so a program that reuses realm's commands attaches it the same way.
export { attachOptionValueGuard, optionValueGuard } from './lib/option-value-guard.js';

/** Commands that operate on workflow definitions (realm workflow <cmd>). */
export const workflowCommands = [
  initCommand,
  workflowListCommand,
  workflowSchemaCommand,
  validateCommand,
  registerCommand,
  watchCommand,
  runCommand,
  testCommand,
];

/** Commands that operate on run instances (realm run <cmd>). */
export const runCommands = [
  listCommand,
  inspectCommand,
  replayCommand,
  diffCommand,
  resumeCommand,
  abandonCommand,
  reclaimCommand,
  respondCommand,
  runAdvanceCommand,
  cleanupCommand,
  purgeCommand,
  exportCommand,
  attemptsCommand,
  drainCommand,
  runMigrateCommand,
  // #616 PR-2c c11b: `realm run import <path…>`.
  runImportCommand,
  runMoveCommand,
];

/** Commands that maintain the store file (realm db <cmd>; #616 PR-2c). */
export const dbCommands = [dbBackupCommand, dbMigrateCommand, dbCheckCommand, dbRestoreCommand];

/**
 * Top-level commands that maintain this machine's store file (#616 R3: `realm rollback`). A list of
 * their own, beside `dbCommands`, and not in `topLevelCommands`: realm-cloud's CLI registers that list,
 * and a command that steps a local store file back has no place in it, nor has one about its `.env` files.
 */
export const storeTopLevelCommands = [rollbackCommand, trustCommandLine];

/**
 * Commands that manage the keys callbacks are signed with (realm callback <cmd>; callback K2a-2). Not
 * in `topLevelCommands`: realm-cloud's CLI registers that list, and these open the local store file.
 */
export const callbackCommands = [callbackKeyCommand];

/**
 * Commands on what workflows save for their later runs (realm memory <cmd>; gap 3). Not in
 * `topLevelCommands`, for the same reason: they read and clear the local store file.
 */
export const memoryCommands = [memoryListCommand, memoryForgetCommand, memoryPurgeCommand];

/** Top-level commands not nested under a subgroup. */
export const topLevelCommands = [
  mcpCommand,
  serveCommand,
  agentCommand,
  webhookCommand,
  listenCommand,
];

// issue #920: the option-value guard, on every command object in the seven lists. Attached BEFORE the
// writer's hook (a command's hooks run in the order they were added): a refusal is printed before the
// writer is installed.
attachOptionValueGuard([
  workflowCommands,
  runCommands,
  dbCommands,
  storeTopLevelCommands,
  callbackCommands,
  memoryCommands,
  topLevelCommands,
]);
// #729 PR-3 (L-1): every command object in the seven lists — nested ones included — carries the
// writer's `preAction` hook, so the one writer is installed in any program that reuses realm's
// commands (cli-cloud attaches the exported hook to its own commands too).
attachWriterHook([
  workflowCommands,
  runCommands,
  dbCommands,
  storeTopLevelCommands,
  callbackCommands,
  memoryCommands,
  topLevelCommands,
]);

/**
 * #715 (b) (03 §A.1, D-22): installs the process's waiter-error sink — a waiter on a store's clock (a
 * gate's expiry timer, `realm listen`'s sweeper) that fails is reported as one line on standard error,
 * `error: <message>`, through the one writer. Called ONCE at the start of a program that runs realm's
 * commands: the CLI's `index.ts`, before it parses its arguments; realm-cloud's CLI calls it too.
 * Without it, core re-throws a waiter's failure from a microtask (an uncaught exception).
 */
export function installClockErrorSink(): void {
  setClockErrorSink((err: unknown): void => {
    console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
  });
}

/** The `realm` program's command tree, as the binary runs it (CP-I: the kept-surface inventory walks it). */
export function buildRealmProgram(): Command {
  const program = new Command('realm').description('Realm workflow engine CLI').version(VERSION);
  const group = (name: string, about: string, commands: Command[]): Command =>
    commands.reduce((g, cmd) => g.addCommand(cmd), new Command(name).description(about));
  program.addCommand(group('workflow', 'Manage workflow definitions', workflowCommands));
  program.addCommand(group('run', 'Manage workflow run instances', runCommands));
  program.addCommand(group('db', 'Maintain the store file', dbCommands));
  program.addCommand(
    group('callback', 'Manage the keys callbacks are signed with', callbackCommands),
  );
  program.addCommand(
    group('memory', 'See and clear what workflows save for their later runs', memoryCommands),
  );
  // #625 PR-2b, named keys: realm's own `serve`, with `realm serve key …`, made for this program, so the
  // shared `serveCommand` that realm-cloud's CLI registers gains no command, and a second program can
  // be built in one process. It gets the guard and the writer's hook, as the seven lists do.
  const serve = makeServeCommand({ keys: true });
  attachOptionValueGuard([[serve]]);
  attachWriterHook([[serve]]);
  for (const cmd of [...storeTopLevelCommands, ...topLevelCommands])
    program.addCommand(cmd === serveCommand ? serve : cmd);
  return program;
}
