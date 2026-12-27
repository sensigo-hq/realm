// no-run-state.ts — Q1 (#592) unit e2: a refusal that names no run's state has no `run_version`. A
// new run is also at version 0, so the 0 these refusals carried up to 0.51.0 said nothing
// (REALM-D002 warned of it there). The SET is fixed at the sites: the six outer catches that build
// `buildPreExecutionErrorEnvelope(…, 0, …)`, and `append_trace`'s when the error carried no version,
// call this; `argsNumbersEnvelope` and `create_workflow`'s refusal never write the field. Never keyed
// on the number: a reply that carries a run's real version keeps it, a new run's 0 included.
import type { McpEnvelope, WithPersonBlock } from '../render-reply.js';

/** A refusal's envelope when it names no run's state. */
export type NoRunStateEnvelope = Omit<McpEnvelope, 'run_version'>;

/** `reply` without its `run_version`; the rest, what it carries under symbols included, as it was. */
export function withoutRunVersion(
  reply: WithPersonBlock<McpEnvelope>,
): WithPersonBlock<NoRunStateEnvelope> {
  const { run_version: _version, ...rest } = reply;
  return rest;
}
