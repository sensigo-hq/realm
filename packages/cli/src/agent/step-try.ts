// step-try.ts: what one try of an agent step has done so far, saved while the step works
// (`RunStore.unsavedTries`), so that it can still be read when the drive is cut before the step's
// result is on the record; and what `realm agent` says of such a try before it runs the step again.
//
// One rule decides when a saved try goes: only when the step's evidence is saved with this try's tool
// calls, or when the try called no tool and its texts are on the record. Nothing here writes the run.
import {
  formatInstantWords,
  WorkflowError,
  type Clock,
  type UnsavedToolCall,
  type UnsavedTry,
  type UnsavedTryStore,
} from '@sensigo/realm';
import { toolCallEnd } from './mcp/mcp-client.js';
import {
  failureModelTextOf,
  rememberingMask,
  unsavedTexts,
  type BeforeSend,
  type CarriedTexts,
  type StepModelTexts,
} from './providers/model-text.js';

/** What {@link StepTry} needs of its drive. */
export interface StepTryContext {
  readonly store: UnsavedTryStore;
  readonly runId: string;
  readonly step: string;
  readonly tryId: string;
  /** `false`: the texts are not kept (`--no-record-model-text`). */
  readonly recordText: boolean;
  /** The texts of the step's model calls that have ended (an earlier answer the engine refused). */
  readonly endedCalls: () => StepModelTexts | undefined;
}

/** One try of an agent step. No method rejects: a store that fails is said once, and the step goes on. */
export class StepTry {
  readonly #of: StepTryContext;
  readonly #tools: Array<{ name: string; answered: boolean }> = [];
  readonly #mask = rememberingMask();
  /** The model call under way, as Realm's own provider tells it ({@link beforeSend}). */
  #call: CarriedTexts | undefined;
  /** One store call at a time, so that a save that began before the row goes cannot put it back. */
  #last: Promise<void> = Promise.resolve();
  #mayHaveRow = false;
  #over = false;
  #warned = false;
  /** How many tool calls the step's evidence holds, when the engine saves it from here on. */
  callsOnEvidence = 0;

  constructor(of: StepTryContext) {
    this.#of = of;
  }

  get step(): string {
    return this.#of.step;
  }

  /** Before a request to the model: the requests answered so far, and this one with no reply. */
  readonly beforeSend: BeforeSend = (answered, sending) => {
    this.#call = { answered, unanswered: sending };
    return this.save();
  };

  /**
   * Runs a tool, listed first as not answered. It stays so while it is awaited, and when it throws an
   * error that its server did not send.
   */
  async callTool<T>(name: string, run: () => Promise<T>): Promise<T> {
    const call = { name, answered: false };
    this.#tools.push(call);
    // The request that asked for the tool is answered.
    if (this.#call !== undefined) this.#call = { ...this.#call, unanswered: undefined };
    await this.save();
    try {
      const answer = await run();
      call.answered = true;
      return answer;
    } catch (err) {
      call.answered = toolCallEnd(err) === 'answered';
      throw err;
    } finally {
      // A provider module tells of no request, so no save would come before its next one: now.
      if (call.answered && this.#call === undefined) await this.save();
    }
  }

  /** Saves the try as it stands; nothing once it is over. */
  save(): Promise<void> {
    if (this.#over) return this.#last;
    this.#mayHaveRow = true;
    const { step, recordText, endedCalls } = this.#of;
    return this.#inTurn(
      () =>
        this.#write(
          failureModelTextOf(unsavedTexts(endedCalls(), this.#call), recordText, this.#mask),
        ),
      (reason) =>
        `⚠ What step '${step}' has done so far could not be saved (${reason}). If the step is cut, Realm can't show which tools it had called.`,
    );
  }

  /** The step's evidence is saved. */
  onEvidence(): Promise<void> {
    return this.#end(this.callsOnEvidence);
  }

  /** A drive-failure entry holds the try's texts; it has no place for its tool calls. */
  onFailureEntry(): Promise<void> {
    return this.#end(0);
  }

  /**
   * The try is over: its row goes, or, with tool calls that are not on the record, only its text. When
   * dropping the text fails, the row stays whole and what it says is true, so nothing is said.
   */
  #end(callsOnRecord: number): Promise<void> {
    if (this.#over) return this.#last;
    this.#over = true;
    if (!this.#mayHaveRow) return this.#last;
    const { store, runId, step, tryId } = this.#of;
    if (this.#tools.length > callsOnRecord) return this.#inTurn(() => this.#write());
    return this.#inTurn(
      () => store.clear(runId, step, tryId),
      (reason) =>
        `⚠ What step '${step}' did is on the record, but Realm's working copy of it could not be removed (${reason}). Realm may list it as a try that is not on the record.`,
    );
  }

  #write(model_text?: UnsavedTry['model_text']): Promise<unknown> {
    const { store, runId, step, tryId } = this.#of;
    return store.save({
      run_id: runId,
      step_id: step,
      try_id: tryId,
      tools: this.#tools.map((call): UnsavedToolCall => ({ ...call })),
      ...(model_text !== undefined ? { model_text } : {}),
    });
  }

  /** `failed` says what a failure means to the user, once per try; without it a failure is silent. */
  #inTurn(act: () => Promise<unknown>, failed?: (reason: string) => string): Promise<void> {
    this.#last = this.#last.then(act).then(
      () => undefined,
      (err: unknown) => {
        if (this.#warned || failed === undefined) return;
        this.#warned = true;
        console.error(failed(err instanceof WorkflowError ? err.code : 'the store failed'));
      },
    );
    return this.#last;
  }
}

/**
 * What `realm agent` prints once it has claimed `step`, before it runs it: the step's tries that called
 * a tool and are not on the record, oldest first; nothing when there is none.
 */
export async function earlierTriesLines(
  store: UnsavedTryStore,
  runId: string,
  step: string,
  clock: Clock,
): Promise<string[]> {
  let tries: UnsavedTry[];
  try {
    tries = (await store.read(runId)).filter((t) => t.step_id === step && t.tools.length > 0);
  } catch {
    return [
      `⚠ What an earlier try of '${step}' had done could not be read. It may have called tools, and this try may call them again.`,
    ];
  }
  if (tries.length === 0) return [];
  const at = clock.now();
  const calls = (t: UnsavedTry): string =>
    t.tools
      .map((c) => `${c.name} ${c.answered ? 'answered' : 'no answer (it may still have run)'}`)
      .join(', ');
  return [
    tries.length === 1
      ? `⚠ An earlier try of '${step}' did not save its result, and it had called tools. This try may call them again:`
      : `⚠ ${tries.length} earlier tries of '${step}' did not save their result, and they had called tools. This try may call them again:`,
    ...tries.map(
      (t) =>
        `    last seen ${formatInstantWords(t.saved_at, 'past_event', at) ?? t.saved_at}: ${calls(t)}`,
    ),
    ...(process.stdout.isTTY === true ? ['    Ctrl+C stops it.'] : []),
  ];
}
