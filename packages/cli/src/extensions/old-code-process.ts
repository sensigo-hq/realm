// old-code-process.ts — the process of one kept copy of a project's code (`old-code.ts` starts it), or of
// today's code in its own folder. It imports the files the ordinary way, says what they export, and calls it
// when asked.
import '../lib/always-ends.js';
import { mkdirSync, readFileSync } from 'node:fs';
import Module, { registerHooks, type ResolveFnOutput } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { WorkflowError } from '@sensigo/realm';
import type { StepContext } from '@sensigo/realm';
import type { KeptCode } from './keep-project-code.js';
import { importModuleNamespace, setJitiOptions } from './load-project-extensions.js';
import { filesToTry, tryJiti } from './jiti-check.js';
import { copyOf, inProject, inStep, place, seeCodeOf, whileLoading } from './old-code-files.js';
import { TYPESCRIPT } from './project-code.js';
import type { Ask, Described, Exports, Format, Told, What } from './old-code.js';

// Absent for today's code, which is seen, found and compiled where it lies.
const [, , copy] = process.argv;
const kept =
  copy === undefined
    ? undefined
    : { ...(JSON.parse(readFileSync(join(copy, 'code.json'), 'utf8')) as KeptCode), copy };
if (kept) seeCodeOf(kept);

// ─── When it ends ───────────────────────────────────────────────────────────────────────────────

// When Realm ends, however it ends, so does this. Code stuck in a loop never hears it, so a thread
// looks once a second as well.
process.on('disconnect', () => process.exit(0));
new Worker(
  `const p = ${process.ppid}; setInterval(() => { if (process.ppid !== p) process.kill(process.pid, 'SIGKILL'); }, 1000);`,
  { eval: true, execArgv: [], env: {} },
).unref();
// Ctrl+C in a terminal reaches this process too: Realm decides what stops.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => {});

// ─── What Realm hears, in one order: the variables the code sets, before what it prints or answers ─

const known: Record<string, string | undefined> = { ...process.env };
function tell(message: Told): void {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env))
    if (value !== undefined && value !== known[name]) env[name] = known[name] = value;
  process.send!({ ...message, ...(Object.keys(env).length > 0 ? { env } : {}) });
}
for (const out of ['stdout', 'stderr'] as const)
  process[out].write = ((text: string | Uint8Array, ...rest: unknown[]) => {
    tell({ out, text: typeof text === 'string' ? text : Buffer.from(text).toString() });
    const done = rest.find((r) => typeof r === 'function') as (() => void) | undefined;
    done?.();
    return true;
  }) as typeof process.stdout.write;

// ─── Where its files are ────────────────────────────────────────────────────────────────────────

/** What `spec` means in the file `parent`: first the copy's file; the project's, if none was kept. */
function find<T>(
  spec: string,
  parent: string | undefined,
  look: (spec: string, parent?: string) => T,
): T {
  const from = copyOf(spec) ?? copyOf(parent);
  if (spec.startsWith('/') && from !== undefined) {
    const path = inProject(spec);
    try {
      return look(from + path);
    } catch {
      return look(path);
    }
  }
  try {
    return look(spec);
  } catch (err) {
    if (copyOf(parent) === undefined) throw err;
    const project = inProject(parent!);
    try {
      return spec.startsWith('.') ? look(resolve(dirname(project), spec)) : look(spec, project);
    } catch {
      throw err;
    }
  }
}
/** As `find`, but a code file is run from where `place` says. `pathOf` gives the path that was found. */
function seek<T>(
  spec: string,
  parent: string | undefined,
  look: (spec: string, parent?: string) => T,
  pathOf: (found: T) => string | undefined,
  missing: string,
): T {
  const found = find(spec, parent, look);
  const at = pathOf(found);
  if (at === undefined) return found;
  let asked: string | undefined;
  if (spec.startsWith('/')) asked = inProject(spec);
  else if (/^\.\.?(\/|$)/.test(spec) && parent !== undefined)
    asked = resolve(dirname(inProject(parent)), spec);
  const to = place(at, asked, missing);
  return to === at ? found : look(to);
}
const pathOfUrl = (url: string | undefined): string | undefined =>
  url?.startsWith('file:') === true ? fileURLToPath(url) : undefined;
const hook = kept && registerHooks;
hook?.({
  resolve(spec, context, next) {
    const isUrl = spec.startsWith('file:');
    const tail = isUrl ? (/[?#].*$/.exec(spec)?.[0] ?? '') : '';
    const required = context.conditions.includes('require');
    return seek<ResolveFnOutput>(
      isUrl ? fileURLToPath(spec) : spec,
      pathOfUrl(context.parentURL),
      (s, from) =>
        next(
          s.startsWith('/') && !required ? pathToFileURL(s).href + tail : s,
          from === undefined ? context : { ...context, parentURL: pathToFileURL(from).href },
        ),
      ({ url }) => pathOfUrl(url),
      required ? 'MODULE_NOT_FOUND' : 'ERR_MODULE_NOT_FOUND',
    );
  },
});
// Node 22 does not ask the hook for `require.resolve`, which is where jiti looks last; 24 does. What is
// replaced here is not documented.
if (kept && Number(process.versions.node.split('.')[0]) < 24) {
  type Resolve = (spec: string, parent?: { filename?: string }, ...rest: unknown[]) => string;
  const finder = Module as unknown as { _resolveFilename: Resolve };
  const node = finder._resolveFilename;
  finder._resolveFilename = (spec, parent, ...rest) =>
    seek<string>(
      spec,
      parent?.filename,
      (s, from) =>
        from === undefined
          ? node.call(finder, s, parent, ...rest)
          : Module.createRequire(from).resolve(s),
      (path) => (path.startsWith('/') ? path : undefined),
      'MODULE_NOT_FOUND',
    );
}
// jiti finds the project's TypeScript by itself, so it is told where that is; and it keeps what it
// compiles beside the copies, never in one.
let toTry: ReturnType<typeof filesToTry> | undefined;
if (kept) {
  const major = process.versions.node.split('.')[0]!;
  const caches = join(kept.copy, '../../code-cache');
  const cache = join(caches, `node-${major}`);
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  toTry = filesToTry(caches);
  const alias = Object.fromEntries([kept, toTry].flatMap((c) => c.own.map((o) => [o, c.copy + o])));
  setJitiOptions({ alias, cache });
}

// ─── What it answers ────────────────────────────────────────────────────────────────────────────

type Thing = Record<string, unknown>;
type Fn = (...args: unknown[]) => unknown;
const DOES = ['execute', 'fetch', 'create', 'update', 'delete', 'process'];
const FIELDS = ['id', 'uses_resources', 'config_schema', 'defaultRetryAfterSeconds'];
const describe = (thing: Thing): Described => ({
  ...Object.fromEntries(FIELDS.map((f) => [f, thing[f]])),
  does: DOES.filter((op) => typeof thing[op] === 'function'),
});
const LISTS = ['adapters', 'handlers', 'processors'];
/** The handlers, adapters and processors of a module that exports a list of them. */
const listed = (value: Thing): Record<string, Record<string, Described>> =>
  Object.fromEntries(
    LISTS.filter((map) => value[map] !== undefined).map((map) => [
      map,
      Object.fromEntries(
        Object.entries(value[map] as Record<string, Thing>).map(([name, t]) => [name, describe(t)]),
      ),
    ]),
  );

class NotLoaded {
  constructor(readonly why: unknown) {}
}
async function exportsOf({ path, label }: What): Promise<{ all: Thing; format: Format }> {
  const load = async (): ReturnType<typeof importModuleNamespace> => {
    if (toTry && TYPESCRIPT.test(path)) await tryJiti(path, toTry);
    return importModuleNamespace(path, label);
  };
  const { namespace, format } = await load().catch((err: unknown) => {
    throw new NotLoaded(err);
  });
  const inner = namespace['default'] as Thing | undefined;
  return { all: inner?.['__esModule'] === true ? { ...namespace, ...inner } : namespace, format };
}
/** What each function made, in a holder: a function may answer with a promise, which is not a handler. */
const made = new Map<number, { thing: unknown }>();
async function thingOf(what: What): Promise<{ thing: unknown }> {
  const { all } = await exportsOf(what);
  const named = all[what.export!];
  if (what.listed !== undefined) {
    const { map, name } = what.listed;
    return { thing: (named as Record<string, Thing>)[map]![name] };
  }
  const { given, as } = what.make!;
  if (!made.has(as)) made.set(as, { thing: (named as Fn)(given) });
  return made.get(as)!;
}
const stops = new Map<number, AbortController>();
async function answer(id: number, what: What, warnings: Set<string>): Promise<unknown> {
  // A handler is told which run it works for; the rest is not.
  const run =
    what.op === 'execute' ? (what.args![1] as Partial<StepContext> | undefined)?.run_id : undefined;
  if (what.export === undefined) {
    const { all, format } = await whileLoading(run, () => exportsOf(what));
    const exports: Exports = {};
    for (const [name, value] of Object.entries(all))
      if (typeof value === 'function') exports[name] = 'function';
      else if (name === 'default' && typeof value === 'object' && value !== null)
        exports[name] = listed(value as Thing);
    return { format, exports };
  }
  const { thing: made } = await whileLoading(run, () => thingOf(what));
  const thing = made as Record<string, Fn>;
  if (what.op === undefined) return describe(thing);
  const stop = new AbortController();
  stops.set(id, stop);
  try {
    return await inStep(run, warnings, () => thing[what.op!]!(...what.args!, stop.signal));
  } finally {
    stops.delete(id);
  }
}
function thrown(err: unknown): NonNullable<Told['error']> {
  if (err instanceof NotLoaded) return { ...thrown(err.why), unloaded: true };
  if (!(err instanceof Error)) return { message: String(err), name: 'Error' };
  const { code } = err as { code?: unknown };
  return {
    message: err.message,
    name: err.name,
    ...(err.stack !== undefined ? { stack: err.stack } : {}),
    ...(typeof code === 'string' ? { code } : {}),
    ...(err instanceof WorkflowError ? { realm: { ...err } } : {}),
  };
}
process.on('message', (asked: Ask) => {
  const { id } = asked;
  if ('settings' in asked) {
    for (const env of [process.env, known]) Object.assign(env, asked.settings);
    return;
  }
  if ('stop' in asked) {
    tell({ id, heard: true });
    return stops.get(id)?.abort();
  }
  const warnings = new Set<string>();
  answer(id, asked, warnings)
    .then((ok) => tell({ id, ok, warnings: [...warnings] }))
    .catch((err: unknown) => tell({ id, error: thrown(err), warnings: [...warnings] }));
});
