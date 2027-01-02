// model-look.ts — before a run's first step: whether the vendor has each model a run will use, and
// whether it has announced the model's end. The question is about the model's name and holds nothing of
// the run. OpenAI's list leaves out names that its chat takes and keeps models that were shut down, so
// where the list says no, or the end has passed, the chat is asked too, with two words of our own, and
// has the last word. Only the vendor's own "no such model" says that a model is gone: any other answer,
// or none, says nothing about it, and the first real request tells.
import {
  capText,
  EFFORTS,
  isO1Model,
  takesNoEffort,
  type Effort,
  type ModelChoice,
  type ModelVendor,
} from '@sensigo/realm';
import {
  ANTHROPIC_DEFAULT_BASE_URL,
  apiErrorParts,
  noSuchAnthropicModel,
  workspaceClientOptions,
  workspaceRefusal,
} from './providers/anthropic-provider.js';
import { OPENAI_MODELS_URL, endpointOf } from './providers/llm-provider.js';
import { originOf } from './providers/agent-utils.js';
import { makeClient, type OwnPlace } from './providers/own-place.js';
import type { Environment } from '../lib/settings-start.js';
import { OPENAI_DEFAULT_BASE_URL } from './providers/openai-provider.js';

/** The longest a look takes, whatever the number of models. */
const LOOK_SECONDS = 5;

const VENDORS = {
  anthropic: { name: 'Anthropic', sdk: '@anthropic-ai/sdk', address: ANTHROPIC_DEFAULT_BASE_URL },
  openai: { name: 'OpenAI', sdk: 'openai', address: OPENAI_DEFAULT_BASE_URL },
} as const satisfies Record<ModelVendor, unknown>;

export const vendorName = (vendor: ModelVendor): string => VENDORS[vendor].name;

/** What the vendor said of one model. `day`: `null` when it gave none, `undefined` when it can't be read. */
type Answer =
  | { is: 'there' }
  | { is: 'ending'; day: string | null | undefined }
  | { is: 'gone'; why: string }
  | { is: 'unknown'; why: string };

/** What a look found, as sentences: the models that are gone, by id; the ends announced; what is not known. */
export interface ModelLook {
  gone: ReadonlyMap<string, string>;
  ending: string[];
  unanswered: string[];
  /** The efforts each model takes, none for one that refuses to be told; no entry: nobody says. */
  takes: ReadonlyMap<string, readonly Effort[]>;
  /** The most each model may write in one answer, as Anthropic says it. */
  rooms: ReadonlyMap<string, number>;
  /** Requests go to another address than the vendor's own, so nothing was asked. */
  isElsewhere?: true;
}

/** At most three of `items`, then how many more. */
export const few = (items: readonly string[]): string =>
  items.slice(0, 3).join(', ') + (items.length > 3 ? ` and ${items.length - 3} more` : '');

/** Where the workflow names the model `id`, for a refusal to begin with; nothing when it doesn't. */
export function placesOf(models: Readonly<Record<string, ModelChoice>>, id: string): string {
  const of = (source: ModelChoice['source']): string[] =>
    Object.keys(models).filter((s) => models[s]!.model === id && models[s]!.source === source);
  const steps = of('step').map((step) => `'${capText(step)}'`);
  return [
    ...(steps.length === 0 ? [] : [`${steps.length === 1 ? 'Step' : 'Steps'} ${few(steps)}`]),
    ...(of('workflow_default').length === 0 ? [] : [`'defaults.model'`]),
  ].join(' and ');
}

/** What brings an open run to the newest version, as a refusal kept on its record has it. */
// eslint-disable-next-line no-restricted-syntax -- kept without marks; where it is printed, `withCommand` marks it (#729 PR-3, L-2).
export const moveCommand = (run: string): string => `realm run move ${run} --force`;

export const notAsked = (vendor: ModelVendor, ids: readonly string[] = []): string =>
  `Models not checked: requests${ids.length > 0 ? ` for ${few(ids)}` : ''} go to another address than ${vendorName(vendor)}'s own.`;

/** Whether the day a vendor plans to stop a model has passed. */
const hasPassed = (day: string): boolean => day < new Date().toISOString().slice(0, 10);

/** The day of a date the vendor gave, in UTC. */
function dayOf(date: unknown): string | null | undefined {
  if (date === undefined || date === null) return null;
  const at = typeof date === 'string' ? Date.parse(date) : NaN;
  return Number.isNaN(at) ? undefined : new Date(at).toISOString().slice(0, 10);
}

function readModel(vendor: ModelVendor, id: string, body: unknown): Answer {
  const model = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  if (typeof model['id'] !== 'string') return { is: 'unknown', why: "an answer Realm can't read" };
  if (vendor === 'openai') {
    const day = dayOf(model['shutdown_date']);
    return day === null ? { is: 'there' } : { is: 'ending', day };
  }
  if (model['lifecycle'] === 'retired') {
    return { is: 'gone', why: `Anthropic has retired the model ${capText(id)}.` };
  }
  return model['lifecycle'] === 'deprecated'
    ? { is: 'ending', day: dayOf(model['retires_at']) }
    : { is: 'there' };
}

/**
 * The efforts that a model takes, as Anthropic's answer about it says; `undefined` when it says nothing.
 * A level that the answer leaves out counts as taken: Anthropic then judges the request itself.
 */
function effortsIn(body: unknown): Effort[] | undefined {
  type Said = { supported?: unknown } | null;
  const { effort } =
    (body as { capabilities?: { effort?: Said & Partial<Record<Effort, Said>> } } | null)
      ?.capabilities ?? {};
  if (effort === undefined || effort === null) return undefined;
  if (effort.supported === false) return [];
  return EFFORTS.filter((word) => effort[word] === undefined || effort[word]?.supported === true);
}

/** What an answer of OpenAI's chat says of the model that was asked: that it is there. */
function readChat(body: unknown): Answer {
  return Array.isArray((body as { choices?: unknown } | null | undefined)?.choices)
    ? { is: 'there' }
    : { is: 'unknown', why: "an answer Realm can't read" };
}

function readRefusal(vendor: ModelVendor, id: string, err: unknown): Answer {
  const { status, type, message } = apiErrorParts(err);
  if (vendor === 'anthropic') {
    const workspace = workspaceRefusal(err);
    if (workspace !== undefined) {
      const why =
        workspace === 'missing' ? 'the key needs a workspace ID' : 'the workspace ID was refused';
      return { is: 'unknown', why };
    }
    if (status === 404 && type === 'not_found_error' && message === `model: ${id}`) {
      return { is: 'gone', why: noSuchAnthropicModel(id) };
    }
  } else if (status === 404 && (err as { code?: unknown }).code === 'model_not_found') {
    const why =
      `OpenAI offers no model named ${capText(id)} to this API key. Check the name, given with ` +
      `--model or in the workflow; models are listed at ${OPENAI_MODELS_URL}, and retired ones at ` +
      'https://developers.openai.com/api/docs/deprecations.';
    return { is: 'gone', why };
  }
  if (typeof status === 'number') return { is: 'unknown', why: `HTTP ${status}` };
  const isUnreadable = err instanceof SyntaxError;
  return { is: 'unknown', why: isUnreadable ? "an answer Realm can't read" : 'no connection' };
}

/** The client the steps' own requests go through, without a second try. */
async function clientOf(
  vendor: ModelVendor,
  baseUrl: string | undefined,
  own: OwnPlace | undefined,
  answered: Set<string> | undefined,
  env: Environment | undefined,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any> {
  const sdk: string = VENDORS[vendor].sdk;
  // An optional package.
  const { default: Client } = await import(sdk);
  const options = {
    maxRetries: 0,
    timeout: LOOK_SECONDS * 1000,
    fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const answer = await fetch(input, init);
      const origin = originOf(input);
      if (origin !== undefined) answered?.add(origin);
      return answer;
    },
    ...(baseUrl !== undefined ? { baseURL: baseUrl } : {}),
    ...(vendor === 'anthropic' && own === undefined ? workspaceClientOptions(env) : {}),
  };
  return makeClient(Client, vendor, options, own, env);
}

function endOf(vendor: ModelVendor, id: string, day: string | null | undefined, users: string) {
  const [by, model] = [vendorName(vendor), `the model ${capText(id)}`];
  if (typeof day !== 'string') {
    const date = day === null ? 'with no date yet' : "with a date Realm can't read";
    return (
      `${by} has announced the end of ${model}, ${date}. The steps that use it (${users}) will ` +
      'fail from that day on. Choose another model.'
    );
  }
  return hasPassed(day)
    ? `${by} planned to retire ${model} on ${day}: it can stop at any moment, and the steps that ` +
        `use it (${users}) will fail then. Choose another model.`
    : `${by} retires ${model} on ${day}, and the steps that use it (${users}) will fail from then ` +
        'on. Choose another model before that day.';
}

/**
 * Asks `vendor` about each model of `uses` (its id, and the steps that use it as a warning names them),
 * all at the same time. Never throws. `signal` ends it early; `answered` takes the address, once it
 * answers.
 */
export async function lookAtModels(
  vendor: ModelVendor,
  uses: ReadonlyMap<string, readonly string[]>,
  {
    baseUrl,
    signal,
    own,
    answered,
    env,
  }: {
    baseUrl?: string | undefined;
    signal?: AbortSignal;
    own?: OwnPlace | undefined;
    answered?: Set<string>;
    /** The settings of the vendors, when they are not this program's own. */
    env?: Environment | undefined;
  } = {},
): Promise<ModelLook> {
  const ids = [...uses.keys()];
  const gone = new Map<string, string>();
  const ending: string[] = [];
  const unanswered: string[] = [];
  const takes = new Map<string, readonly Effort[]>();
  const rooms = new Map<string, number>();
  const look = { gone, ending, unanswered, takes, rooms };
  if (ids.length === 0) return look;
  let client: Awaited<ReturnType<typeof clientOf>>;
  let answers: Answer[];
  let why = `the installed ${VENDORS[vendor].sdk} package can't ask`;
  try {
    // OpenAI's o1 models never go to `--base-url`.
    const address = ids.every(isO1Model) ? undefined : baseUrl;
    client = await clientOf(vendor, address, own, answered, env);
    if (endpointOf(client, VENDORS[vendor].address) === 'custom') {
      return { ...look, isElsewhere: true };
    }
  } catch {
    why = `the ${VENDORS[vendor].sdk} package can't be loaded`;
  }
  // OpenAI's answer about a model doesn't say it.
  if (vendor === 'openai') ids.filter(takesNoEffort).forEach((id) => takes.set(id, []));
  if (typeof client?.models?.retrieve !== 'function') {
    answers = ids.map(() => ({ is: 'unknown', why }));
  } else {
    const end = new AbortController();
    const late = new Promise<Answer>((resolve) =>
      end.signal.addEventListener('abort', () =>
        resolve({ is: 'unknown', why: `no answer in ${LOOK_SECONDS} seconds` }),
      ),
    );
    const stop = (): void => end.abort();
    const timer = setTimeout(stop, LOOK_SECONDS * 1000);
    signal?.addEventListener('abort', stop);
    const options = { signal: end.signal };
    const answerOf = (
      id: string,
      question: () => Promise<unknown>,
      read: (body: unknown) => Answer,
    ): Promise<Answer> => {
      const asked = async (): Promise<Answer> => {
        try {
          return read(await question());
        } catch (err) {
          return end.signal.aborted ? late : readRefusal(vendor, id, err);
        }
      };
      return Promise.race([asked(), late]);
    };
    const ask = async (id: string): Promise<Answer> => {
      const listed = await answerOf(
        id,
        () =>
          vendor === 'anthropic'
            ? client.models.retrieve(id, {}, options)
            : client.models.retrieve(id, options),
        (body) => {
          const efforts = vendor === 'anthropic' ? effortsIn(body) : undefined;
          if (efforts !== undefined) takes.set(id, efforts);
          const room = (body as { max_tokens?: unknown } | null)?.max_tokens;
          if (typeof room === 'number' && room > 0) rooms.set(id, room);
          return readModel(vendor, id, body);
        },
      );
      const hasEnded =
        listed.is === 'ending' && typeof listed.day === 'string' && hasPassed(listed.day);
      if (vendor !== 'openai' || !(listed.is === 'gone' || hasEnded)) return listed;
      const messages = [{ role: 'user', content: 'Say yes.' }];
      const said = await answerOf(
        id,
        () =>
          client.chat.completions.create(
            { model: id, messages, max_completion_tokens: 16 },
            options,
          ),
        readChat,
      );
      return said.is === 'gone' || !hasEnded ? said : listed;
    };
    answers = await Promise.all(ids.map(ask));
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
  const byReason = new Map<string, string[]>();
  answers.forEach((answer, i) => {
    const id = ids[i]!;
    if (answer.is === 'gone') gone.set(id, answer.why);
    if (answer.is === 'ending') ending.push(endOf(vendor, id, answer.day, few(uses.get(id)!)));
    if (answer.is === 'unknown') {
      byReason.set(answer.why, [...(byReason.get(answer.why) ?? []), capText(id)]);
    }
  });
  for (const [reason, about] of byReason) {
    unanswered.push(
      `Models not checked: ${vendorName(vendor)} gave no usable answer about ${few(about)} (${reason}).`,
    );
  }
  return look;
}
