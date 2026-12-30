// model-wait.ts — `runner.wait_for_model` in realm.yaml: a step whose model is overloaded or doesn't
// answer waits, longer and longer, and sends the same request to the same model again, until it is
// answered or the time is up. A step that declares `retry` or `on_model_failure` never waits: its
// author has already decided.
import {
  capText,
  formatDuration,
  instantText,
  modelRetryWaitMs,
  type ClaimModelWait,
  type ModelAttempt,
  type RetryConfig,
  type StepDefinition,
} from '@sensigo/realm';
import type { ModelWaitTime } from '../extensions/load-project-extensions.js';

/** What a drive's steps share: how long one may wait, and which addresses have answered. */
export interface ModelWaits extends ModelWaitTime {
  /** The origin of each address (or a provider module's name) that answered in this drive, errors included. */
  readonly answered: Set<string>;
}

/** 5 seconds, then double each time, up to 5 minutes. */
const PAUSES: RetryConfig = {
  max_attempts: 1,
  backoff: 'exponential',
  base_delay_ms: 5_000,
  max_delay_ms: 300_000,
};

export const mayWait = (step: StepDefinition): boolean =>
  step.execution === 'agent' && step.retry === undefined && step.on_model_failure === undefined;

/** The answers that say the model can't be reached for now. A rate limit is not one of them. */
export const isOutage = (status: number): boolean => status >= 500 || status === 408;

/** `40 s`, `41 min`, `3h 10m`. */
function span(ms: number): string {
  if (ms < 120_000) return `${Math.ceil(ms / 1000)} s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`;
  return formatDuration(ms).replace(/ 0[hm]$/, '');
}

/** The time of day here, with the day when it is not today's. */
function timeOfDay(at: Date, today: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  const time = `${two(at.getHours())}:${two(at.getMinutes())}`;
  if (at.toDateString() === today.toDateString()) return time;
  return `${time} on ${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

/** `HTTP 529`, `no connection`, `no answer in time`. */
export function failureWords({
  status,
  error_class,
}: Pick<ModelAttempt, 'status' | 'error_class'>): string {
  if (status !== null) return `HTTP ${status}`;
  return error_class === 'connection_error' ? 'no connection' : 'no answer in time';
}

/** A step's wait, as another program shows it at `now`. */
export function modelWaitWords(wait: ClaimModelWait, now: Date): string {
  const [since, until] = [wait.since, wait.until].map((at) => instantText(Date.parse(at)));
  const end =
    now.getTime() <= Date.parse(wait.until)
      ? `until ${until} at the latest`
      : `until ${until}; its last try is under way`;
  return `waiting for its model since ${since} (${failureWords(wait)}), ${end}`;
}

/** Said at the start of a run whose `waiting` steps may wait. `requestMs`: the longest limit of one request. */
export function waitStartLine(
  waits: ModelWaits | undefined,
  waiting: ReadonlyArray<[string, StepDefinition]>,
  requestMs: ((step: [string, StepDefinition]) => number) | undefined,
): string | undefined {
  if (waits === undefined || waiting.length === 0) return undefined;
  const line = `If a model is overloaded, a step waits up to ${waits.said} for it (wait_for_model in realm.yaml)`;
  if (requestMs === undefined) return `${line}.`;
  const longest = Math.max(...waiting.map(requestMs));
  return `${line}, and one request may then take ${span(longest)} more.`;
}

/** One step's waits for its model in one drive, over all its requests. */
export class ModelWait {
  /** The failed tries, kept once the step has waited after one. */
  readonly attempts: ModelAttempt[] = [];
  /** Said after the step's failure: why it was not waited for. */
  notWaited: string | undefined;
  /** The current request's place among the step's requests, from 0. */
  request = -1;
  /** What is left of the time, before the current outage. */
  private leftMs: number;
  /** From the first failed try that is waited for, until a try is answered. */
  private outage: { since: number; tries: number; isLast: boolean } | undefined;

  constructor(
    private readonly of: {
      waits: ModelWaits;
      step: string;
      /** As the lines name it; `undefined` when a provider module chooses it. */
      model: string | undefined;
      /** Whether another try may be sent after a pause. It never returns once the drive is stopping. */
      mayTry: () => Promise<boolean>;
      /** The time of day, for the lines it says. */
      at: () => Date;
      say: (line: string) => void;
      /** Keeps the wait on the step's claim, for other programs to see; nothing: it is over. */
      note: (wait?: ClaimModelWait) => Promise<void>;
      isTerminal: boolean;
    },
  ) {
    this.leftMs = of.waits.limitMs;
  }

  private get subject(): string {
    const { step, model } = this.of;
    return `Step '${step}': ${model === undefined ? 'the model' : capText(model)}`;
  }

  /** A request begins; `resend`: it answers the failed try before it, and is the same request. */
  begins(resend: ModelAttempt['then']): void {
    if (resend === undefined) {
      this.request += 1;
      return;
    }
    const last = this.attempts.at(-1);
    if (last?.request !== this.request) return;
    last.then = resend;
    last.wait_ms = 0;
  }

  async answered(): Promise<void> {
    if (this.outage === undefined) return;
    const waited = performance.now() - this.outage.since;
    this.outage = undefined;
    this.leftMs = Math.max(0, this.leftMs - waited);
    this.of.say(`✓ ${this.subject} answers again, after ${span(waited)}.`);
    await this.of.note();
  }

  /**
   * A try failed. Waits when it is one to wait for and there is time left, and answers whether the
   * request is to be sent again. `address`: where it was sent, as {@link ModelWaits.answered} has it.
   * `isAnswered`: Realm answers this failure itself, with another request.
   */
  async failed(
    attempt: ModelAttempt,
    address: string | undefined,
    isAnswered = false,
  ): Promise<boolean> {
    if (isAnswered || !this.isWaitedFor(attempt, address)) {
      if (this.outage !== undefined) this.attempts.push(attempt);
      return false;
    }
    const now = performance.now();
    this.outage ??= { since: now, tries: 0, isLast: false };
    const { outage } = this;
    const left = outage.since + this.leftMs - now;
    const asked = attempt.retry_after_ms ?? 0;
    if (outage.isLast || left <= 0 || asked > left) {
      const isAsked = !outage.isLast && left > 0;
      const { said, limitMs } = this.of.waits;
      const waited =
        this.leftMs === limitMs
          ? `did not answer for ${said}`
          : `did not answer, and the step has waited ${said} in all`;
      // Nothing is kept of a step that never waited.
      if (this.attempts.length > 0) this.attempts.push({ ...attempt, exhausted_by: 'wait_limit' });
      this.of.say(
        isAsked
          ? `✗ ${this.subject} asks to wait ${span(asked)}, longer than what is left of wait_for_model.`
          : `✗ ${this.subject} ${waited} (wait_for_model in realm.yaml).`,
      );
      return false;
    }
    outage.tries += 1;
    const pause = Math.min(left, Math.max(asked, modelRetryWaitMs(PAUSES, outage.tries)));
    outage.isLast = pause === left;
    const waited: ModelAttempt = { ...attempt, wait_ms: Math.round(pause) };
    this.attempts.push(waited);
    const at = this.of.at();
    const end = new Date(at.getTime() + left);
    this.of.say(
      `⏳ ${this.subject} is not answering (${failureWords(attempt)}). Next try in ${span(pause)}; ` +
        `Realm waits until ${timeOfDay(end, at)}.${this.of.isTerminal ? ' Ctrl+C stops it.' : ''}`,
    );
    if (outage.tries === 1) {
      const { status, error_class } = attempt;
      await this.of.note({
        since: at.toISOString(),
        until: end.toISOString(),
        error_class,
        status,
      });
    }
    await new Promise((resolve) => setTimeout(resolve, pause));
    const goesOn = await this.of.mayTry();
    if (!goesOn) waited.wait_ms = null;
    return goesOn;
  }

  private isWaitedFor(attempt: ModelAttempt, address: string | undefined): boolean {
    const { kind, status, error_class } = attempt;
    if (kind !== 'transient') return false;
    if (status !== null) return isOutage(status);
    if (error_class !== 'connection_error') return true;
    if (address !== undefined && this.of.waits.answered.has(address)) return true;
    const where = address === undefined ? 'its address' : address.replace(/^https?:\/\//, '');
    this.notWaited =
      `Nothing has answered at ${where} in this run yet, so Realm does not wait for it. ` +
      'Check the address and that the server runs.';
    return false;
  }
}

const WAITS = new WeakMap<object, ModelWait>();
const ADDRESSES = new WeakMap<object, Set<string>>();

/** From here on the requests sent under `clock` are noted in `answered`, and waited for with `wait`. */
export function waitUnder(clock: object, { answered }: ModelWaits, wait?: ModelWait): void {
  ADDRESSES.set(clock, answered);
  if (wait !== undefined) WAITS.set(clock, wait);
}

export const waitOf = (clock: object): ModelWait | undefined => WAITS.get(clock);

export const answeredUnder = (clock: object): Set<string> | undefined => ADDRESSES.get(clock);
