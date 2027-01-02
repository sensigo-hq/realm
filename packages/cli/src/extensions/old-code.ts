// old-code.ts — a kept copy of a project's code runs in a process of its own: one for each copy and Node,
// from the first step that needs it until this program ends, shared by every run of that code, so what
// the code remembers between two steps still holds. So does the code of a project whose `.env` gives it
// other values than this program has, from its folder (`Folder`): one for each folder and values. The
// loader gets stand-ins for what the code exports; realm.yaml, passwords, masking and the run's record
// stay in this process.
import { fork, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  environmentEntries,
  noteFailureWords,
  StepOutcomeUnknown,
  WorkflowError,
} from '@sensigo/realm';
import type { StepHandlerResult } from '@sensigo/realm';
import { addDeclaredValues, writerSynced } from '../output/writer.js';
import { realHome } from './keep-project-code.js';
import { keptNode, NODE_HERE } from './kept-node.js';
import type { ValueSet } from '../lib/settings-file.js';

export type Format = 'esm' | 'cjs' | 'ts-jiti';
/** A handler, adapter or processor as its process describes it: its plain fields, and what it does. */
export type Described = { does: string[] } & Record<string, unknown>;
/** A module's exports: `made` for a function, else the maps of a list of extensions. */
export type Exports = Record<string, 'function' | Record<string, Record<string, Described>>>;
/** What is asked of the process: a module's exports; with `export`, one thing; with `op`, a call. */
export interface What {
  path: string;
  label: string;
  export?: string;
  /** Where it is in a list of extensions. */
  listed?: { map: string; name: string };
  /** What its function was given, and a number of its own: made once, and again in a new process. */
  make?: { given: unknown; as: number };
  op?: string;
  args?: unknown[];
}
/** Its first message, `settings`: what the project's `.env` says. */
export type Ask = { id: number } & (What | { stop: true } | { settings: Record<string, string> });
/**
 * What the process says. Everything crosses as JSON, as a run's record is kept: a Date that a step gives
 * back is text in the record and for the next step in either case.
 */
export interface Told {
  id?: number;
  /** Variables the code has set since the last message. */
  env?: Record<string, string>;
  out?: 'stdout' | 'stderr';
  text?: string;
  /** It heard that it is to stop. */
  heard?: true;
  /** What a step is to be told of the code files it asked for. */
  warnings?: string[];
  ok?: unknown;
  error?: {
    message: string;
    name: string;
    stack?: string;
    code?: string;
    realm?: object;
    /** A module could not be loaded. */
    unloaded?: true;
  };
}

/** A copy, and the major version of the kept Node it runs on; without one, this program's. */
export interface Copy extends Partial<ValueSet> {
  copy: string;
  node?: string;
}
/** Today's code, run from where it lies. */
export interface Folder extends ValueSet {
  folder: string;
}
type On = Copy | Folder;
const keyOf = (on: On): string =>
  'copy' in on ? `${on.copy} ${on.node ?? ''} ${on.set ?? ''}` : `in ${on.folder} ${on.set}`;

interface Call {
  /** What it runs of a step's code; absent when it only loads it. */
  op: string | undefined;
  resolve: (value: unknown) => void;
  reject: (why: Error) => void;
  /** Set while the process has been told to stop this call and has not answered. */
  deaf?: NodeJS.Timeout;
}
interface OldProcess {
  child: ChildProcess;
  calls: Map<number, Call>;
  /** What it says is taken in order: a password is hidden before the text that holds it is shown. */
  said: Promise<void>;
}
/**
 * The variables this program started with. What the project's code set in this program since (a password
 * from a file of its own) is not passed on: a file read again would not replace it.
 */
const startedWith = { ...process.env };
delete startedWith['NODE_OPTIONS'];
const live = new Map<string, OldProcess>();
/** Whether the process of that copy is there. */
export const runsOldCode = (copy: On): boolean => live.has(keyOf(copy));
let last = 0;

/** The module at `path`: a stand-in for each thing it exports. */
export async function importOldCode(
  copy: On,
  path: string,
  label: string,
): Promise<{ namespace: Record<string, unknown>; format: Format }> {
  const module = { path, label };
  const { format, exports } = (await ask(copy, module)) as { format: Format; exports: Exports };
  const mapped = <A, B>(of: Record<string, A>, to: (name: string, a: A) => B): Record<string, B> =>
    Object.fromEntries(Object.entries(of).map(([name, a]) => [name, to(name, a)]));
  const namespace = mapped(exports, (name, what) =>
    what === 'function'
      ? async (given: unknown) => {
          const one = { ...module, export: name, make: { given, as: ++last } };
          return standIn(copy, one, (await ask(copy, one)) as Described);
        }
      : mapped(what, (map, entries) =>
          mapped(entries, (entry, described) =>
            standIn(copy, { ...module, export: name, listed: { map, name: entry } }, described),
          ),
        ),
  );
  return { namespace, format };
}

function standIn(copy: On, one: What, { does, ...fields }: Described): object {
  const call =
    (op: string) =>
    (...given: unknown[]): Promise<unknown> => {
      const signal = given.find((a): a is AbortSignal => a instanceof AbortSignal);
      return ask(copy, { ...one, op, args: given.filter((a) => a !== signal) }, signal);
    };
  return { ...fields, ...Object.fromEntries(does.map((op) => [op, call(op)])) };
}

function ask(copy: On, what: What, signal?: AbortSignal): Promise<unknown> {
  const p = live.get(keyOf(copy)) ?? start(copy);
  const id = ++last;
  // Nothing hears a send that fails: the process is gone then, and its end answers the call.
  const send = (message: Ask): void => void p.child.send(message, () => {});
  return new Promise((resolve, reject) => {
    const call: Call = { op: what.op, resolve, reject };
    p.calls.set(id, call);
    holdOpen(p);
    send({ id, ...what });
    const stop = (): void => {
      if (!p.calls.has(id)) return;
      send({ id, stop: true });
      call.deaf = setTimeout(() => p.child.kill('SIGKILL'), 5000);
    };
    if (signal?.aborted === true) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });
}

/** While the process runs something this program waits for it; idle, it keeps no program open. */
function holdOpen({ child, calls }: OldProcess): void {
  const way = calls.size > 0 ? 'ref' : 'unref';
  child[way]();
  child.channel?.[way]();
}

function start(on: On): OldProcess {
  const { copy, node } = 'copy' in on ? on : {};
  // This program's own Node can have been upgraded since it began, and its file be gone.
  const isHere = node === undefined && existsSync(process.execPath);
  const home = copy !== undefined ? join(copy, '../..') : realHome();
  const kept = isHere ? undefined : keptNode(home, node ?? NODE_HERE);
  const execPath = kept ?? (node === undefined ? process.execPath : undefined);
  if (execPath === undefined)
    throw new Error(`The Node ${node} that Realm kept for this run is no longer in Realm's folder`);
  const key = keyOf(on);
  const program = fileURLToPath(new URL('./old-code-process.js', import.meta.url));
  const child = fork(program, copy !== undefined ? [copy] : [], {
    execPath,
    env: startedWith,
    execArgv: [],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const p: OldProcess = { child, calls: new Map(), said: Promise.resolve() };
  live.set(key, p);
  child.send({ id: 0, settings: on.values ?? {} } satisfies Ask, () => {});
  const forget = (): void => {
    if (live.get(key) === p) live.delete(key);
  };
  const settle = (id: number): Call | undefined => {
    const call = p.calls.get(id);
    clearTimeout(call?.deaf);
    p.calls.delete(id);
    holdOpen(p);
    return call;
  };
  const take = async ({
    id,
    env,
    out,
    text,
    heard,
    ok,
    error,
    warnings = [],
  }: Told): Promise<void> => {
    if (env !== undefined) {
      hide(key, env);
      await writerSynced();
    }
    if (out !== undefined) process[out].write(text!);
    if (id === undefined) return;
    if (heard === true) return clearTimeout(p.calls.get(id)?.deaf);
    const call = settle(id);
    if (error === undefined) return call?.resolve(warned(call.op, ok, warnings));
    if (error.unloaded === true) forget(); // Node remembers a module that failed to load
    // What the step was refused, when the code gave another reason.
    const more = warnings.filter((w) => !error.message.includes(/^'[^']*'/.exec(w)![0]));
    if (more.length > 0) error.message += ` (${more.join(' ')})`;
    call?.reject(call.op !== undefined ? asThrown(error) : noteFailureWords(asThrown(error)));
    if (live.get(key) !== p && p.calls.size === 0) child.kill('SIGKILL');
  };
  child.on('message', (told: Told) => {
    p.said = p.said.then(() => take(told));
  });
  // What the programs it starts print comes through these; they go out through this process's masking.
  for (const name of ['stdout', 'stderr'] as const) {
    createInterface({ input: child[name]! }).on('line', (l) => process[name].write(l + '\n'));
    (child[name] as Socket).unref();
  }
  const whose = copy !== undefined ? 'the code this run began with' : "this project's code";
  const over = (exitCode: number | null, signal: string | null, failed?: Error): void => {
    forget();
    p.said = p.said.then(() => {
      for (const id of [...p.calls.keys()]) {
        const { op, reject } = settle(id)!;
        const how = failed?.message ?? signal ?? `exit ${exitCode}`;
        // It never started: nothing was done.
        if (op !== undefined && failed === undefined)
          reject(new StepOutcomeUnknown(exitCode, signal));
        else reject(new Error(`The process for ${whose} stopped (${how})`));
      }
    });
  };
  child.on('error', (err) => {
    if (child.pid === undefined) over(null, null, err);
  });
  child.on('exit', (code, signal) => {
    forget();
    // What it said last may still be on its way.
    if (child.connected) child.once('disconnect', () => over(code, signal));
    else over(code, signal);
  });
  return p;
}

/** For the masking only, by the environment's own rule: never into this program's environment. */
function hide(key: string, env: Record<string, string>): void {
  const secret = environmentEntries(env, { audience: 'log' });
  addDeclaredValues(
    Object.fromEntries(secret.map(({ source, value }) => [`${key} ${source}`, value])),
  );
}

/** A handler's answer takes the warnings into the step's record; the rest has only the log for them. */
function warned(op: string | undefined, ok: unknown, warnings: string[]): unknown {
  const result = ok as StepHandlerResult | undefined;
  if (warnings.length === 0) return ok;
  if (op === 'execute' && result?.abort === undefined)
    return { ...result, warn: { message: [result?.warn?.message, ...warnings].join(' ').trim() } };
  for (const w of warnings) console.warn(`[realm] ${w}`);
  return ok;
}

function asThrown({ message, name, stack, code, realm }: NonNullable<Told['error']>): Error {
  const err =
    realm !== undefined
      ? new WorkflowError(message, realm as ConstructorParameters<typeof WorkflowError>[1])
      : Object.assign(new Error(message), { name, ...(code !== undefined ? { code } : {}) });
  if (stack !== undefined) err.stack = stack;
  return err;
}
