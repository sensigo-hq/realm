// memory-forget.ts — `realm memory forget` (gap 3): a customer asks a shop to forget her; the operator
// types her key once, and what Realm remembered under it in that workflow is gone from the store and its
// files. The matching and the deleting are the home's (`home-forget.ts` of the store package); this file
// reads the key, checks it and says the words.
//
// The key is a person's email address more often than not. It comes on standard input, never as an
// argument, which a terminal keeps in its history, and NOTHING printed here holds it: a refusal gives a
// line's number, never the line, and a stray argument is refused without being repeated.
import { NAME_PATTERN } from '@sensigo/realm';
import type { MemoryForgetFound, MemoryForgetMatch } from '@sensigo/realm-store-sqlite';
import { Command } from 'commander';
import { openCliHome, type CliHome } from '../lib/home.js';
import { entriesOf, keyNames, printStoreFile, run } from './memory.js';

const NAME = new RegExp(NAME_PATTERN);
const NAME_WORDS = 'letters, digits and underscores, starting with a letter';

const TYPE_THE_KEY =
  'Type the key, one part per line, as name=value, for example customer_email=<address>. End with an empty line.';

const NOT_AN_ARGUMENT =
  'This command takes a workflow, --memory and --force. The key is read from standard input, never from an ' +
  'argument: a terminal keeps its history. Nothing was deleted.';

const WHAT_IT_CANNOT_SEE =
  'Other runs may still hold this key: runs that only looked it up, runs still open, and runs whose entries ' +
  'were cleared before. An open run can save it again; run this command again once it has ended.';

/** Standard input's lines up to an empty one, each without its line end (`\n` or `\r\n`) and no other change. */
async function readLines(): Promise<string[]> {
  const lines: string[] = [];
  let rest = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    rest += String(chunk);
    for (let end = rest.indexOf('\n'); end !== -1; end = rest.indexOf('\n')) {
      const line = rest.slice(0, rest[end - 1] === '\r' ? end - 1 : end);
      if (line === '') return lines;
      lines.push(line);
      rest = rest.slice(end + 1);
    }
  }
  return rest === '' ? lines : [...lines, rest];
}

/** The key the lines give; throws the refusal of the first bad line, which never repeats it. */
function keyOf(lines: readonly string[]): Record<string, string> {
  const refuse = (why: string): never => {
    throw new Error(`${why} Nothing was deleted.`);
  };
  if (lines.length === 0) {
    refuse('No key was given on standard input: one part per line, as name=value.');
  }
  const key = new Map<string, string>();
  for (const [i, line] of lines.entries()) {
    const at = line.indexOf('=');
    const name = line.slice(0, at);
    const value = line.slice(at + 1);
    if (at === -1) refuse(`Line ${i + 1} is not name=value.`);
    if (!NAME.test(name)) refuse(`Line ${i + 1}: what is before = is not a name (${NAME_WORDS}).`);
    if (key.has(name)) refuse(`Line ${i + 1} gives a name that an earlier line gave.`);
    if (value.trim() === '') refuse(`Line ${i + 1} has no value after =.`);
    key.set(name, value);
  }
  return Object.fromEntries(key);
}

/** `offers 2 entries and the hold of run <id>, tickets 1 entry`. */
function matchWords(matched: readonly MemoryForgetMatch[]): string {
  const live = matched.filter((m) => m.entries > 0 || m.held_by !== undefined);
  // A hold that has ended is worth a word only when nothing else matched.
  if (live.length === 0) {
    return matched
      .map((m) => `${m.memory} no entry, only a hold that had already ended`)
      .join(', ');
  }
  return live
    .map(({ memory, entries, held_by }) => {
      const parts = [
        ...(entries > 0 ? [entriesOf(entries)] : []),
        ...(held_by === undefined ? [] : [`the hold of run ${held_by}`]),
      ];
      return `${memory} ${parts.join(' and ')}`;
    })
    .join(', ');
}

/** Which runs saved the entries, and still hold the key; `undefined` when there was no entry. */
function runsLine({ matched, runs, runs_gone }: MemoryForgetFound): string | undefined {
  const entries = matched.reduce((sum, m) => sum + m.entries, 0);
  if (entries === 0) return undefined;
  const them = entries === 1 ? 'it' : 'them';
  if (runs.length === 0) {
    return runs_gone === 1
      ? `The run that saved ${them} was already deleted.`
      : `The ${runs_gone} runs that saved ${them} were already deleted.`;
  }
  const gone =
    runs_gone === 0
      ? ''
      : ` ${runs_gone} more ${runs_gone === 1 ? 'was' : 'were'} already deleted.`;
  return runs.length === 1
    ? `This run saved ${them} and still holds the key and its messages: ${runs[0]!}. ` +
        `To delete it once it has ended: realm run purge ${runs[0]!} --force.${gone}`
    : `These runs saved ${them} and still hold the key and their messages: ${runs.join(', ')}. ` +
        `To delete one that has ended: realm run purge <id> --force.${gone}`;
}

/** Why nothing matched: what the workflow's saved entries use as key, or that it has none. */
async function noMatchLine(home: CliHome, workflow: string, memory?: string): Promise<string> {
  const saved = (await home.listMemory()).filter(
    (m) => m.workflow_id === workflow && m.entries > 0,
  );
  // The word is not repeated: it may be the key, typed where the workflow goes.
  if (saved.length === 0) return 'The workflow you named has no saved memory. Nothing was deleted.';
  const asked = saved.filter((m) => memory === undefined || m.memory === memory);
  if (asked.length === 0) {
    return `Workflow '${workflow}' has no saved entry in a memory named '${memory!}'. Nothing was deleted.`;
  }
  const where = memory === undefined ? workflow : `${workflow} · ${memory}`;
  const uses = asked.map((m) => (memory === undefined ? `${m.memory} ` : '') + keyNames(m));
  return (
    `Nothing in '${where}' is saved under this key. Its saved entries use: ${uses.join('; ')}. ` +
    'Keys are compared exactly, capitals included. Nothing was deleted.'
  );
}

interface ForgetFlags {
  readonly memory?: string;
  readonly force?: boolean;
}

/** Runs `realm memory forget`: every line printed; throws a refusal's words. */
async function memoryForget(args: readonly string[], flags: ForgetFlags): Promise<0> {
  const [workflow = '', ...stray] = args;
  const { memory, force } = flags;
  // Commander's own refusals repeat the word, and the word may be the key.
  if (stray.length > 0 || workflow.startsWith('-') || workflow.includes('=')) {
    throw new Error(NOT_AN_ARGUMENT);
  }
  if (memory !== undefined && !NAME.test(memory)) {
    throw new Error(`--memory takes a memory's name (${NAME_WORDS}). Nothing was deleted.`);
  }
  if (process.stdin.isTTY) console.error(TYPE_THE_KEY);
  const key = keyOf(await readLines());
  const request = { workflow_id: workflow, key, ...(memory === undefined ? {} : { memory }) };
  const home = await openCliHome();
  const report = force === true ? await home.forgetMemory(request) : undefined;
  const found = report ?? (await home.previewMemoryForget(request));
  if (found.matched.length === 0) {
    console.log(await noMatchLine(home, workflow, memory));
  } else {
    const what = `this key in '${workflow}': ${matchWords(found.matched)}.`;
    console.log(
      report !== undefined
        ? `Forgot ${what}`
        : `Would forget ${what} Nothing was deleted; add --force to delete.`,
    );
    const runs = runsLine(found);
    if (runs !== undefined) console.log(runs);
  }
  if (report !== undefined) printStoreFile(report);
  console.log(WHAT_IT_CANNOT_SEE);
  return 0;
}

export const memoryForgetCommand = new Command('forget')
  .description(
    'Permanently delete what one workflow saved under one key, such as one customer; the key is read from standard input (IRREVERSIBLE — dry-run by default)',
  )
  .argument('<workflow>', "The workflow's id")
  .option('--memory <name>', 'Only this memory of the workflow')
  .option('--force', 'Actually delete (without this, forget only reports what WOULD be deleted)')
  .allowExcessArguments()
  .allowUnknownOption()
  .action((_workflow: string, flags: ForgetFlags, command: Command) =>
    run(() => memoryForget(command.args, flags)),
  );
