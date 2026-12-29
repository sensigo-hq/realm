// How a model's answer ended. An answer that stopped too early is never used, and none of the tools
// it asks for is called: a refund call cut after "Maria" has no amount. The one place that knows the
// vendors' words for it; every site that reads an answer asks here first.
import { WorkflowError } from '@sensigo/realm';
import { passedSnippet, sanitizeError } from './agent-utils.js';
import { SUBMIT_TOOL_NAME } from './request-layout.js';

/** An answer that can't be used, whatever it holds. */
export interface EndedEarly {
  /**
   * `cut_off`: at its length limit. `no_room`: the conversation no longer fits the model.
   * `not_finished`: it stopped for another reason, or never began.
   */
  why: 'cut_off' | 'refused' | 'no_room' | 'not_finished';
  /** What the step says of it: a sentence for a person, its texts escaped, masked and bounded. */
  message: string;
}

type Vendor = 'Anthropic' | 'OpenAI';

/** Each vendor's own words. Any other word is read as a normal end, as before. */
const WHY: Readonly<Record<Vendor, Readonly<Record<string, EndedEarly['why']>>>> = {
  Anthropic: {
    max_tokens: 'cut_off',
    refusal: 'refused',
    model_context_window_exceeded: 'no_room',
  },
  OpenAI: { length: 'cut_off', content_filter: 'refused' },
};

const messageOf = (
  vendor: Vendor,
  why: EndedEarly['why'],
  word: string,
  tools: readonly string[],
): string => {
  if (why === 'refused') {
    return `${vendor}'s model refused the request (${word}).`;
  }
  if (why === 'no_room') {
    return (
      `The conversation of this step no longer fits the model (${word}), so Realm did not use the ` +
      'answer. Give the step less text or fewer tool calls.'
    );
  }
  if (why === 'not_finished') {
    return (
      `${vendor} did not finish its answer (${word}), so Realm did not use it and called none of ` +
      'the tools it asked for.'
    );
  }
  const asked = [...new Set(tools)].join(', ');
  return (
    `${vendor}'s answer was cut off at its length limit (${word}), so Realm did not use it` +
    (asked === '' ? '' : ` and called none of the tools it asked for: ${passedSnippet(asked)}`) +
    '. Ask the step for a shorter answer, or split the step in two.'
  );
};

const endedAs = (
  vendor: Vendor,
  word: unknown,
  tools: readonly (string | undefined)[],
): EndedEarly | undefined => {
  if (typeof word !== 'string' || !Object.hasOwn(WHY[vendor], word)) return undefined;
  const why = WHY[vendor][word]!;
  const names = tools.filter((name) => name !== undefined && name !== SUBMIT_TOOL_NAME);
  return { why, message: messageOf(vendor, why, word, names as string[]) };
};

/** `undefined`: it ended normally, or with no word Realm knows, and is read as any answer. */
export function anthropicEndedEarly(response: {
  stop_reason?: unknown;
  content?: Array<{ type: string; name?: string }>;
}): EndedEarly | undefined {
  const calls = (response.content ?? []).filter((block) => block.type === 'tool_use');
  return endedAs(
    'Anthropic',
    response.stop_reason,
    calls.map((block) => block.name),
  );
}

/** The same for OpenAI, whose refusal can also be a text of its own beside a normal end. */
export function openAiEndedEarly(response: {
  choices?: Array<{
    finish_reason?: unknown;
    message?: { refusal?: unknown; tool_calls?: Array<{ function?: { name?: string } }> | null };
  }>;
}): EndedEarly | undefined {
  const choice = response.choices?.[0];
  const said = choice?.message?.refusal;
  if (typeof said === 'string' && said !== '') return refusedSaying(said);
  const calls = choice?.message?.tool_calls ?? [];
  return endedAs(
    'OpenAI',
    choice?.finish_reason,
    calls.map((call) => call.function?.name),
  );
}

const refusedSaying = (said: string): EndedEarly => ({
  why: 'refused',
  message: `OpenAI's model refused the request (refusal): ${passedSnippet(said)}`,
});

/** An answer of OpenAI's `/v1/responses`, with what tells how it ended. */
interface Response {
  status?: string;
  error?: { code?: string; message?: string } | null;
  incomplete_details?: { reason?: string } | null;
  output?: Array<{
    type?: string;
    status?: string;
    name?: string;
    content?: Array<{ type?: string; refusal?: string }>;
  }>;
}

/** OpenAI's codes for a failure of its own that it reports inside an answer, by their HTTP status. */
const SERVER_FAILED: Readonly<Record<string, number>> = {
  server_error: 500,
  rate_limit_exceeded: 429,
};

/** An answer of `/v1/responses` that says OpenAI's server failed or had no room for the request. */
export function openAiResponsesServerFailed(
  response: unknown,
): { status: number; code: string; message: string } | undefined {
  const { code = '', message = code } = (response as Response).error ?? {};
  return Object.hasOwn(SERVER_FAILED, code)
    ? { status: SERVER_FAILED[code]!, code, message }
    : undefined;
}

/** How an answer of `/v1/responses` ended; `undefined` when it is whole. */
export function openAiResponsesEndedEarly(response: unknown): EndedEarly | undefined {
  const { status = 'completed', error, incomplete_details, output } = response as Response;
  const items = Array.isArray(output) ? output : [];
  const refusal = items.flatMap((item) => item.content ?? []).find((p) => p.type === 'refusal');
  if (refusal !== undefined) return refusedSaying(refusal.refusal ?? '');
  const calls = items.filter((item) => item.type === 'function_call');
  const names = calls.map((call) => call.name ?? '');
  const ended = (why: EndedEarly['why'], word: string): EndedEarly => ({
    why,
    message: messageOf('OpenAI', why, word, names),
  });
  const reason = incomplete_details?.reason;
  if (status === 'incomplete' && reason === 'max_output_tokens') return ended('cut_off', reason);
  if (status === 'incomplete' && reason === 'content_filter') return ended('refused', reason);
  const cutCall = calls.find((call) => (call.status ?? 'completed') !== 'completed');
  if (status === 'completed' && error == null && cutCall === undefined && Array.isArray(output)) {
    return undefined;
  }
  const said = error == null ? reason : [error.code, error.message].filter(Boolean).join(': ');
  const missing = Array.isArray(output) ? undefined : 'no output';
  const more = said ?? (cutCall && `${cutCall.name}: ${cutCall.status}`) ?? missing;
  return ended('not_finished', passedSnippet([status, more].filter(Boolean).join(', ')));
}

/** Fails the model request when its answer ended early: an answer Realm could not use. */
export function refuseEndedEarly(ended: EndedEarly | undefined): void {
  if (ended === undefined) return;
  throw new WorkflowError(sanitizeError(ended.message), {
    code: 'ENGINE_STEP_FAILED',
    category: 'ENGINE',
    agentAction: 'stop',
    retryable: false,
  });
}
