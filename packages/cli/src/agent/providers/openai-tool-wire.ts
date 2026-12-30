// openai-tool-wire.ts — the two ways a step with tools asks OpenAI. At OpenAI's own address it asks
// `/v1/responses`, the only place where the current models take tools; at any other address it asks
// `/v1/chat/completions`, which every service that copies OpenAI has. The loop in openai-provider.ts is
// one: a way says only how a request is written and how its answer is read.
import type { Effort } from '@sensigo/realm';
import {
  openAiEndedEarly,
  openAiResponsesEndedEarly,
  openAiResponsesServerFailed,
  type EndedEarly,
} from './answer-end.js';
import { passedSnippet, type WireCounters } from './agent-utils.js';
import {
  openAiAnsweredText,
  openAiSentText,
  openAiResponsesText,
  type ModelTextReport,
} from './model-text.js';
import type { OpenAiUsage } from './openai-provider.js';

type Rec = Record<string, unknown>;

/** A tool as Realm offers it; `strict` is what this request asks for it. */
export interface OfferedTool {
  name: string;
  description: string;
  parameters: Rec;
  strict: boolean;
}

/** What one request of the loop says, before it is written in either way. */
export interface ToolAsk {
  model: string;
  /** The conversation so far, in the way's own shape. */
  history: unknown[];
  tools: OfferedTool[];
  /** Whether the answer is asked for as a JSON object. */
  json: boolean;
  /** The step's tool calls are used up: this request asks for the answer only. */
  isLast: boolean;
}

/** What the loop reads of an answer. */
export interface ToolAnswer {
  calls: Array<{ id: string; name: string; arguments: string }>;
  text: string;
  /** What goes back to the model as its own turn. */
  turn: unknown[];
}

export interface ToolWire {
  /** The part of the client's package that sends it. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SDK is an optional package.
  api(client: any): { create(body: Rec, options: Rec): Promise<unknown> };
  /** The answer as it came; one that says OpenAI's server failed is thrown, as its HTTP error is. */
  check(answer: Promise<unknown>, counters: WireCounters): Promise<unknown>;
  body(ask: ToolAsk): Rec;
  /** What asks for an effort. */
  effort(effort: Effort): Rec;
  endedEarly(response: unknown): EndedEarly | undefined;
  read(response: unknown): ToolAnswer;
  toolResult(id: string, content: string): Rec;
  usage(response: unknown): OpenAiUsage | undefined;
  sentText(body: Rec): ModelTextReport;
  answeredText(body: Rec, response: unknown): ModelTextReport;
}

interface ChatMessage {
  content: string | null;
  tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
}

/** `/v1/chat/completions`. */
const CHAT: ToolWire = {
  api: (client) => client.chat.completions,
  check: (answer) => answer,
  body: ({ model, history, tools, json, isLast }) => ({
    model,
    messages: history,
    ...(tools.length > 0 && !isLast
      ? {
          tools: tools.map(({ strict, ...tool }) => ({
            type: 'function',
            // Written only when it is asked for: here a tool without it is not strict.
            function: { ...tool, ...(strict ? { strict } : {}) },
          })),
        }
      : {}),
    ...(json ? { response_format: { type: 'json_object' } } : {}),
  }),
  effort: (effort) => ({ reasoning_effort: effort }),
  endedEarly: (response) => openAiEndedEarly(response as Parameters<typeof openAiEndedEarly>[0]),
  read: (response) => {
    const { message } = (response as { choices: Array<{ message: ChatMessage }> }).choices[0]!;
    const text = message.content ?? '';
    const calls = (message.tool_calls ?? []).map(({ id, function: call }) => ({ ...call, id }));
    return {
      calls,
      text,
      turn: calls.length > 0 ? [message] : [{ role: 'assistant', content: text }],
    };
  },
  toolResult: (id, content) => ({ role: 'tool', tool_call_id: id, content }),
  usage: (response) => (response as { usage?: OpenAiUsage } | null)?.usage ?? undefined,
  sentText: openAiSentText,
  answeredText: openAiAnsweredText,
};

/** `body` of `/v1/chat/completions`, asking for the step's effort. Without one it stays as it is. */
export const withChatEffort = (body: Rec, effort: Effort | undefined): Rec =>
  effort === undefined ? body : { ...body, ...CHAT.effort(effort) };

/** An item of an answer on `/v1/responses`, with what Realm reads of it. */
interface OutputItem {
  type?: string;
  phase?: string;
  content?: Array<{ type?: string; text?: string }>;
  call_id?: string;
  name?: string;
  arguments?: string;
}

/** `/v1/responses`. */
const RESPONSES: ToolWire = {
  api: (client) => client.responses,
  check: async (answer, counters) => {
    const response = await answer.catch((err: unknown) => {
      // The package itself can't read an answer that has no `output`: that answer is not finished.
      if (err instanceof TypeError) return {};
      throw err;
    });
    const failed = openAiResponsesServerFailed(response);
    if (failed === undefined) return response;
    const { status, code, message } = failed;
    // The record, `retry` and `on_model_failure` read what the last send saw, not the HTTP 200.
    counters.lastStatus = status;
    throw Object.assign(new Error(`${status} ${passedSnippet(message)}`), { status, code });
  },
  body: ({ model, history, tools, json, isLast }) => ({
    model,
    input: history,
    // Left out, OpenAI keeps the conversation.
    store: false,
    ...(tools.length > 0
      ? {
          // Left out, `strict` is true here, and OpenAI makes every optional field required.
          tools: tools.map(({ strict, ...tool }) => ({ type: 'function', ...tool, strict })),
          ...(isLast ? { tool_choice: 'none' } : {}),
        }
      : {}),
    ...(json ? { text: { format: { type: 'json_object' } } } : {}),
  }),
  effort: (effort) => ({ reasoning: { effort } }),
  endedEarly: openAiResponsesEndedEarly,
  read: (response) => {
    const { output } = response as { output: OutputItem[] };
    // A message marked as commentary is said along the way ("Let me look that up"), not the answer.
    const said = output
      .filter((item) => item.type === 'message' && item.phase !== 'commentary')
      .at(-1);
    const parts = (said?.content ?? []).filter((part) => part.type === 'output_text');
    return {
      calls: output
        .filter((item) => item.type === 'function_call')
        .map((call) => ({ id: call.call_id!, name: call.name!, arguments: call.arguments! })),
      text: parts.map((part) => part.text).join(''),
      // Whole and in order, the model's encrypted thinking among them, or it has to think again.
      turn: output,
    };
  },
  toolResult: (id, content) => ({ type: 'function_call_output', call_id: id, output: content }),
  usage: (response) => {
    const { usage } = response as {
      usage?: {
        input_tokens?: number;
        output_tokens?: number;
        input_tokens_details?: OpenAiUsage['prompt_tokens_details'];
      } | null;
    };
    if (usage == null) return undefined;
    return {
      prompt_tokens: usage.input_tokens,
      completion_tokens: usage.output_tokens,
      prompt_tokens_details: usage.input_tokens_details,
    } as OpenAiUsage;
  },
  sentText: (body) => openAiResponsesText(body),
  answeredText: openAiResponsesText,
};

/** Why a step with tools asks the older way. */
type Older = 'other_address' | 'old_package';

/**
 * The way for a client, by the address it will really ask: OpenAI's own is `api.openai.com` or a host
 * under it (`eu.api.openai.com`), over https. A package `openai` from before 4.87 knows only the older way.
 */
export function toolWireFor(client: { baseURL?: unknown; responses?: unknown }): {
  wire: ToolWire;
  older?: Older;
} {
  const to = typeof client.baseURL === 'string' ? URL.parse(client.baseURL) : undefined;
  if (to !== undefined) {
    const isOpenAi = to?.protocol === 'https:' && /(^|\.)api\.openai\.com$/.test(to.hostname);
    if (!isOpenAi) return { wire: CHAT, older: 'other_address' };
  }
  return client.responses === undefined
    ? { wire: CHAT, older: 'old_package' }
    : { wire: RESPONSES };
}

const OLDER: Readonly<Record<Older, string>> = {
  other_address:
    'This address was asked the older way (Chat Completions), the only one Realm uses for another ' +
    "address than OpenAI's own. Use a model that takes tools there.",
  old_package:
    "The installed openai package is too old for this model's tools. Run: npm install openai@6",
};

/** One sentence for a request with tools that OpenAI refused, when Realm knows what to do about it. */
export function explainToolRefusal(err: unknown, older: Older | undefined): string | undefined {
  const { status, message } = err as { status?: unknown; message?: unknown };
  if (typeof message !== 'string') return undefined;
  if (older !== undefined)
    return status === 400 && message.includes('/v1/responses') ? OLDER[older] : undefined;
  return (status === 401 || status === 403) && /permission|scope/i.test(message)
    ? "Steps with tools use OpenAI's Responses interface. A key with limited permissions needs the " +
        'write permission for Responses.'
    : undefined;
}
