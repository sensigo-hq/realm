// anthropic-parts.ts — an answer of Anthropic that comes in parts, put together into the message that a
// whole answer has, so that everything after it reads both alike. A long answer is asked for this way.
// It is whole only when its last part (`message_stop`) came: the client's reader also ends, without an
// error, when the answer is stopped halfway. Before that nothing of it is used.
import { anthropicEndedEarly } from './answer-end.js';
import {
  StepLimitPassed,
  clientRetries,
  levers,
  passedSnippet,
  perAttemptMsOf,
  sleep,
  type LlmClock,
  type WireCounters,
} from './agent-utils.js';
import type { CallTexts } from './model-text.js';

type Rec = Record<string, unknown>;
type Create = (body: Rec, options: Rec) => Promise<unknown>;
type Block = Rec & { type: string };
interface Message extends Rec {
  content: Block[];
  usage?: Rec | null;
  stop_reason?: unknown;
}

/** One event of an answer in parts, with what Realm reads of it. */
interface Part {
  type?: string;
  message?: Message;
  index?: number;
  content_block?: Block;
  delta?: Rec;
  usage?: Rec | null;
}

/** Anthropic's words for a fault of its own, with the status each has before an answer begins. */
const FAULTS: Readonly<Record<string, { status: number; said: string }>> = {
  overloaded_error: { status: 529, said: 'an overload' },
  api_error: { status: 500, said: 'a fault of its own' },
  timeout_error: { status: 504, said: 'a timeout of its own' },
  rate_limit_error: { status: 429, said: 'a rate limit' },
};

/** The text a delta of this kind goes on with. */
const TEXTS: Readonly<Record<string, string>> = { text_delta: 'text', thinking_delta: 'thinking' };

/** `into`, with every value of `from` that is one. */
const merge = (into: Rec | null | undefined, from: Rec | null | undefined): Rec => ({
  ...into,
  ...Object.fromEntries(Object.entries(from ?? {}).filter(([, value]) => value != null)),
});

/** Puts the parts of one answer together. */
class Assembly {
  message: Message | undefined;
  /** A tool call's arguments, by block, as text until the block ends. */
  private readonly inputs = new Map<number, string>();
  private hasBadInput = false;

  /** Whether the answer is whole with this part. */
  add(part: Part): boolean {
    const { type, index = -1, delta = {} } = part;
    if (type === 'message_start' && part.message !== undefined) {
      this.message = { ...part.message, content: [] };
    }
    const { message } = this;
    if (message === undefined) return false;
    const block = message.content[index];
    if (type === 'content_block_start') {
      message.content[index] = { ...part.content_block! };
    } else if (type === 'content_block_delta' && block !== undefined) {
      const kind = String(delta['type']);
      const text = TEXTS[kind];
      if (text !== undefined) block[text] = `${String(block[text] ?? '')}${String(delta[text])}`;
      if (kind === 'signature_delta') block['signature'] = delta['signature'];
      if (kind === 'citations_delta') {
        block['citations'] = [...((block['citations'] as unknown[]) ?? []), delta['citation']];
      }
      if (kind === 'input_json_delta') {
        this.inputs.set(index, (this.inputs.get(index) ?? '') + String(delta['partial_json']));
      }
    } else if (type === 'content_block_stop' && block !== undefined) {
      const input = this.inputs.get(index) ?? '';
      try {
        if (input !== '') block['input'] = JSON.parse(input);
      } catch {
        this.hasBadInput = true;
      }
    } else if (type === 'message_delta') {
      Object.assign(message, delta);
      message.usage = merge(message.usage, part.usage);
    }
    if (type !== 'message_stop') return false;
    // An answer that was cut off says so itself; any other has whole arguments.
    return !this.hasBadInput || anthropicEndedEarly(message) !== undefined;
  }
}

/** A break in the middle of an answer: a dropped connection, for whoever decides on another try. */
class BrokeOff extends Error {
  override name = 'APIConnectionError';
  constructor(cause: unknown) {
    super("Anthropic's answer broke off before its end, so Realm did not use it.", { cause });
  }
}

/** Anthropic's own word that it failed in the middle of an answer. */
class FailedMidway extends Error {
  readonly status: number | undefined;
  constructor(
    readonly type: string,
    said: unknown,
    cause: unknown,
  ) {
    const fault = Object.hasOwn(FAULTS, type) ? FAULTS[type] : undefined;
    const why = fault === undefined ? `${type}: ${passedSnippet(said)}` : type;
    super(
      `Anthropic reported ${fault?.said ?? 'an error'} in the middle of its answer (${why}), so ` +
        'Realm did not use it.',
      { cause },
    );
    this.status = fault?.status;
  }
}

/** What the client's reader threw in the middle of an answer. */
function brokenBy(err: unknown): Error {
  const of = err as { type?: unknown; error?: { error?: { type?: unknown; message?: unknown } } };
  const said = of?.error?.error;
  const type = said?.type ?? of?.type;
  return typeof type === 'string' ? new FailedMidway(type, said?.message, err) : new BrokeOff(err);
}

/** What to raise: of a limit that nobody chose, the step's own too. */
const leversOf = ({ perAttemptSource, ...clock }: LlmClock): string =>
  levers(
    perAttemptSource === 'default' ? clock : { ...clock, perAttemptSource: perAttemptSource! },
  );

/** The requests of one call whose answers come in parts. */
export class AnswersInParts {
  /** An answer that began and has not ended. */
  private begun: Message | undefined;
  /** Keeps what a broken answer cost: its message, without its content and with what it read only. */
  keep: (message: Rec) => void = () => {};

  constructor(
    /** The most the model may write, its thinking included. */
    private readonly maxTokens: number,
    private readonly clock: LlmClock | undefined,
    private readonly counters: WireCounters,
  ) {}

  /** Keeps the cost of an answer that began and will not end; whether there was one. */
  keepBroken(): boolean {
    const { begun } = this;
    this.begun = undefined;
    if (begun === undefined) return false;
    // How much it had written is not known: the first part's figure is not that.
    const { output_tokens: _, ...usage } = begun.usage ?? {};
    this.keep({ ...begun, usage, content: [] });
    return true;
  }

  /**
   * Sends `body` with `create` and gives the whole answer. An answer that breaks is asked for again as
   * often as the client would have sent a request that failed before one: it never does this itself.
   */
  async ask(create: Create, body: Rec, options: Rec): Promise<unknown> {
    const { clock, counters } = this;
    const signal = options['signal'] as AbortSignal | undefined;
    const sentBefore = counters.attempts;
    counters.isInParts = true;
    for (;;) {
      this.keepBroken();
      const sent = counters.attempts - sentBefore;
      try {
        return await this.read(create, body, signal, clientRetries(clock) - sent);
      } catch (err) {
        const isBreak =
          err instanceof BrokeOff || (err instanceof FailedMidway && err.status !== undefined);
        const tries = counters.attempts - sentBefore;
        if (!isBreak || tries > clientRetries(clock) || signal?.aborted) throw err;
        await sleep(500 * 2 ** (tries - 1));
        if (signal?.aborted) throw err;
      }
    }
  }

  /** One answer, to its last part, within the step's limit. */
  private async read(
    create: Create,
    body: Rec,
    signal: AbortSignal | undefined,
    maxRetries: number,
  ): Promise<unknown> {
    const { clock } = this;
    const limitMs = perAttemptMsOf(clock);
    const limit = new AbortController();
    const timer = limitMs === undefined ? undefined : setTimeout(() => limit.abort(), limitMs);
    const answer = new Assembly();
    let failure: unknown;
    let hasBegun = false;
    try {
      const parts = (await create(
        { ...body, max_tokens: this.maxTokens, stream: true },
        {
          signal: signal === undefined ? limit.signal : AbortSignal.any([signal, limit.signal]),
          maxRetries,
          // The client's own covers the wait for the first part only.
          ...(limitMs === undefined ? {} : { timeout: 2 ** 31 - 1 }),
        },
      )) as AsyncIterable<Part>;
      hasBegun = true;
      for await (const part of parts) {
        const isWhole = answer.add(part);
        this.begun = answer.message;
        if (isWhole) {
          this.begun = undefined;
          return answer.message;
        }
      }
    } catch (err) {
      failure = err;
    } finally {
      clearTimeout(timer);
    }
    if (limit.signal.aborted) throw new StepLimitPassed(limitMs!, leversOf(clock!));
    if (!hasBegun) throw failure;
    const broken = brokenBy(failure);
    if (broken instanceof FailedMidway && broken.status !== undefined) {
      // The record, `retry` and `on_model_failure` read what the last send saw, not the HTTP 200.
      this.counters.lastStatus = broken.status;
    }
    throw broken;
  }
}

/** `create`, or for answers that come in parts, what gives them whole. */
export const whole = (parts: AnswersInParts | undefined, create: Create): Create =>
  parts === undefined ? create : (body, options) => parts.ask(create, body, options);

/** Handles a call's failed send: the cost of a broken answer is kept, and it isn't an unanswered request. */
export const failedOf =
  (parts: AnswersInParts | undefined, texts: CallTexts) =>
  (err: unknown): never => {
    if (parts?.keepBroken() === true) texts.unanswered = undefined;
    throw err;
  };
