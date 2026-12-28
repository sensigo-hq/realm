// run-version.ts: which version of its workflow a run is on, in the words a person reads. The number of
// a copy is its place in the workflow's list of registrations, never the file's own `version`.
import {
  deriveRunPhase,
  formatInstantWords,
  heldVersionHash,
  readAttributed,
  scanListedRuns,
  shellWord,
  workflowVersionOf,
  type EvidenceSnapshot,
  type RunRecord,
  type RunStore,
  type WorkflowRegistrar,
  type WorkflowVersionPlace,
} from '@sensigo/realm';
import { writerCtx } from '../output/writer.js';
import { UNSHOWABLE_NAME, describeProgram } from './holder-render.js';

/** What `realm run inspect` says of a run's versions. */
export interface RunVersionWords {
  /** The lines under `Workflow:`: the run's version, then one for each time it was moved. */
  readonly lines: readonly string[];
  /** What an entry's own line adds: nothing when its version is the run's. */
  readonly ofEntry: (entry: EvidenceSnapshot) => string;
}

const NONE: RunVersionWords = { lines: [], ofEntry: () => '' };

/**
 * The words for `run`, read at `at`; none on a registrar that keeps no list of registrations. `codeLine`
 * stands under its version.
 */
export async function runVersionWords(
  run: RunRecord,
  at: Date,
  registry: Pick<WorkflowRegistrar, 'describeVersion'>,
  codeLine?: string,
): Promise<RunVersionWords> {
  if (registry.describeVersion === undefined) return NONE;
  const moves = run.moves ?? [];
  const recorded = run.evidence.flatMap((e) => e.definition_hash ?? []);
  const named = [run.definition?.hash ?? '', ...recorded, ...moves.flatMap((m) => [m.from, m.to])];
  const places = new Map<string, WorkflowVersionPlace | undefined>();
  for (const hash of new Set(named.filter((h) => h !== ''))) {
    places.set(hash, await registry.describeVersion(run.workflow_id, hash));
  }
  const time = (stamp: string): string => formatInstantWords(stamp, 'past_event', at) ?? stamp;
  // A text registered more than once: the newest registration that was there at `when`.
  const copyAt = (place: WorkflowVersionPlace | undefined, when: string) =>
    place?.registrations.filter((r) => r.registered_at <= when).at(-1) ?? place?.registrations[0];
  const name = (hash: string, when: string): string => {
    const place = places.get(hash);
    const copy = copyAt(place, when);
    if (copy !== undefined) return `copy ${copy.number}`;
    return place === undefined ? 'a version this store does not have' : 'a file never registered';
  };

  const phase = deriveRunPhase(run);
  const over = phase === 'completed' || phase === 'aborted';
  const held = heldVersionHash(run);
  const place = held === undefined ? undefined : places.get(held);
  const line = (): string => {
    if (run.definition?.follows === true) {
      return `${over ? 'followed' : 'follows'} the newest (open_runs: follow).`;
    }
    if (held === undefined && over) return 'not recorded.';
    if (held === undefined || place === undefined) {
      return over
        ? 'one this store does not have.'
        : 'not held to one; its next step takes the newest.';
    }
    const copy = copyAt(place, run.definition?.at ?? run.created_at);
    const own =
      copy === undefined
        ? `a file that was never registered, kept ${time(place.kept_at)}.`
        : `copy ${copy.number} of ${run.workflow_id}, registered ${time(copy.registered_at)}.`;
    const newest =
      place.newest === undefined || place.newest.hash === held
        ? ''
        : ` The newest is copy ${place.newest.number}` +
          (over
            ? '.'
            : `: ${writerCtx().cmd(`realm run move ${run.id}`)} shows what it would change.`);
    const upgraded =
      run.definition?.origin !== 'upgrade' || run.definition.at === undefined
        ? ''
        : ` Held to ${copy === undefined ? 'it' : `copy ${copy.number}`} since the store moved to format 4, ${time(run.definition.at)}` +
          (recorded.length < run.evidence.length
            ? '; which version its earlier steps ran with was not recorded.'
            : '.');
    return own + newest + upgraded;
  };
  return {
    lines: [
      `Version: ${line()}`,
      ...(codeLine !== undefined ? [codeLine] : []),
      ...moves.map((m) => {
        const read = readAttributed(m.by);
        const by =
          read.by !== null
            ? `, by ${describeProgram(read, writerCtx())}`
            : read.absent_cause === 'name_unreadable'
              ? `, by ${UNSHOWABLE_NAME}`
              : '';
        const steps = Object.entries(m.renamed ?? {}).map(([was, is]) => `${was} is now ${is}`);
        const { from: had, to: has } = m.project_code ?? {};
        const code = onlyNodeMoved(had, has) ?? "the project's code of that day";
        const files = m.taken?.map((entry) => `'${entry}'`).join(', ');
        const brought = [
          ...(m.project_code !== undefined || files === undefined ? [code] : []),
          ...(files !== undefined ? [`${files} of that day`] : []),
        ].join(' and ');
        const to =
          m.from === m.to
            ? `to ${brought}`
            : `from ${name(m.from, m.at)} to ${name(m.to, m.at)}` +
              (m.project_code !== undefined || files !== undefined ? `, with ${brought}` : '');
        return (
          `Moved ${to}, ${time(m.at)}${by}` + `${steps.length > 0 ? `: ${steps.join(', ')}` : ''}.`
        );
      }),
    ],
    ofEntry: (entry) => {
      const hash = entry.definition_hash;
      if (hash === undefined) return recorded.length > 0 ? '   version not recorded' : '';
      return hash === held && place !== undefined
        ? ''
        : `   with ${name(hash, entry.completed_at)}`;
    },
  };
}

/** A day as a person reads it: `25 Dec`. */
export const dayWords = (when: Date): string =>
  when.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/** When the code a run keeps was the project's: at its start, or its last move that brought code. */
export function codeKeptWords(run: Pick<RunRecord, 'moves' | 'created_at'>): string {
  const brought = run.moves?.filter((move) => move.project_code !== undefined).at(-1);
  return momentWords(brought?.at ?? run.created_at);
}
/** A moment as a person reads it: `25 Dec, 14:03`. */
export function momentWords(stamp: string): string {
  const at = new Date(stamp);
  const time = at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return `${dayWords(at)}, ${time}`;
}

/** What a move brought when it brought only another Node: `Node 24`. */
export function onlyNodeMoved(
  from: RunRecord['project_code'],
  to: RunRecord['project_code'],
): string | undefined {
  if (from?.kept !== true || to?.kept !== true) return undefined;
  if (from.hash !== to.hash || from.node === to.node) return undefined;
  return to.node !== undefined ? `Node ${to.node}` : 'the Node of that day';
}

/** The command that brings a run today's code, as the terminal's lines give it (`oldCodeSentence`). */
export const inTerminal = (command: string): string => `: ${writerCtx().cmd(command)}`;

/** The hash of the workflow's newest version; `undefined` when none can be read. */
export async function newestVersionHash(
  registry: Pick<WorkflowRegistrar, 'get'>,
  workflowId: string,
): Promise<string | undefined> {
  return registry
    .get(workflowId)
    .then((definition) => workflowVersionOf(definition).hash)
    .catch(() => undefined);
}

/**
 * The open runs a registration leaves on an earlier version, or on earlier code by `isOnOldCode`: how
 * many, and the line that says so. A registration of the version that was the newest already leaves none
 * on an earlier version. `undefined` when there are none, and when they cannot be counted: the
 * registration itself succeeded.
 */
export async function runsLeftBehind(
  runs: RunStore,
  registry: Pick<WorkflowRegistrar, 'get' | 'getVersion'>,
  workflowId: string,
  before: string | undefined,
  isOnOldCode?: (run: Pick<RunRecord, 'project_code' | 'definition'>) => boolean,
): Promise<{ count: number; line: string } | undefined> {
  try {
    const newest = await newestVersionHash(registry, workflowId);
    const isNew = newest !== before;
    if (newest === undefined || (!isNew && isOnOldCode === undefined)) return undefined;
    const kept = new Map<string, boolean>();
    const isOnOldVersion = async (run: Pick<RunRecord, 'definition'>): Promise<boolean> => {
      const held = heldVersionHash(run);
      if (!isNew || held === undefined || held === newest) return false;
      if (!kept.has(held)) {
        kept.set(held, (await registry.getVersion?.(workflowId, held)) !== undefined);
      }
      return kept.get(held) === true;
    };
    let count = 0;
    let onOldVersion = 0;
    let latest = '';
    let now = new Date(0);
    const open = { workflow: workflowId, terminal: false };
    for await (const page of scanListedRuns(runs, open, { pageSize: 1000 })) {
      now = page.read_at;
      for (const item of page.items) {
        if (item.kind !== 'run') continue;
        const run = item.run.record;
        if (await isOnOldVersion(run)) onOldVersion += 1;
        else if (isOnOldCode?.(run) !== true) continue;
        count += 1;
        if (run.updated_at > latest) latest = run.updated_at;
      }
    }
    if (count === 0) return undefined;
    const day = dayWords(new Date(latest));
    const changed = day === dayWords(now) ? 'today' : `on ${day}`;
    const what = [
      ...(onOldVersion > 0 ? ['on an earlier version'] : []),
      ...(onOldVersion < count ? ['on earlier code'] : []),
    ].join(' or ');
    const who =
      count === 1
        ? `1 open run stays ${what}, changed ${changed}. See what moving it`
        : `${count} open runs stay ${what}, the latest changed ${changed}. See what moving them`;
    const move = writerCtx().cmd(`realm run move --workflow ${shellWord(workflowId)}`);
    return { count, line: `${who} would change: ${move}` };
  } catch {
    return undefined;
  }
}
