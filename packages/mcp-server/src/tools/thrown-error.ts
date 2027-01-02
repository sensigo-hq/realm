// thrown-error.ts — gap 2, unit (iv-b2b): the one way the six tools whose call loads the project's
// code (execute_step, advance_run, start_run, start_run_batch, submit_human_response,
// present_question) turn what their handler threw into the `WorkflowError` their reply is built
// from: a `WorkflowError` as it is; a step whose code died as what is known of it; anything else as `ENGINE_INTERNAL`, with its message. A throw
// marked as a failure's words (the project's code failing to load) keeps its mark on the error it
// becomes, so core's error envelope marks the reply and the door shapes `errors[0]`.
import {
  buildPreExecutionErrorEnvelope,
  WorkflowError,
  carriesFailureWords,
  noteFailureWords,
  outcomeUnknownError,
  StepOutcomeUnknown,
  type ClassTable,
} from '@sensigo/realm';
import { MCP_ENVELOPE_TABLE } from '../render-reply.js';

/** What a tool's handler threw, as the `WorkflowError` its error reply is built from. */
export function workflowErrorOfThrown(err: unknown): WorkflowError {
  if (err instanceof WorkflowError) return err;
  if (err instanceof StepOutcomeUnknown) return outcomeUnknownError(err, true);
  const converted = new WorkflowError(err instanceof Error ? err.message : String(err), {
    code: 'ENGINE_INTERNAL',
    category: 'ENGINE',
    agentAction: 'stop',
    retryable: false,
  });
  noteNotices(converted, noticesWith(err));
  return carriesFailureWords(err) ? noteFailureWords(converted) : converted;
}

const notices = new WeakMap<object, readonly string[]>();
const noticesWith = (err: unknown): readonly string[] => notices.get(Object(err) as object) ?? [];
/** Keeps with a load that failed what a person should know of the workflow's project. */
export function noteNotices(err: unknown, lines: readonly string[]): void {
  if (typeof err === 'object' && err !== null && lines.length > 0) notices.set(err, lines);
}

/** The reply of a call that failed before anything began, with those lines in its `warnings`. */
export function failedReply(
  ...of: Parameters<typeof buildPreExecutionErrorEnvelope>
): ReturnType<typeof buildPreExecutionErrorEnvelope> {
  const reply = buildPreExecutionErrorEnvelope(...of);
  return { ...reply, warnings: [...reply.warnings, ...noticesWith(of[3])] };
}

/**
 * The classes of that reply. Its values are withheld, because what to hide isn't known then. These lines are
 * the program's own words and hold no value, so they are shown: when nothing else stands in `warnings`.
 */
export function failedTable(err: WorkflowError): ClassTable {
  const own = noticesWith(err);
  const areOwn = (value: unknown): boolean =>
    Array.isArray(value) && value.every((line) => own.includes(line as string));
  const warnings = { choose: (value: unknown) => (areOwn(value) ? 'fact' : 'bounded') } as const;
  return { ...MCP_ENVELOPE_TABLE, warnings };
}
