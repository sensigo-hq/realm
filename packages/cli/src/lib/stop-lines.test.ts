// stop-lines.test.ts — each part of "this program's own" without which a stop must not say a step
// or a cleanup was cut.
import { describe, expect, it } from 'vitest';
import type { RunRecord, WorkflowDefinition } from '@sensigo/realm';
import { cutLines, type StopOwn } from './stop-lines.js';

const workflow = { id: 'w', name: 'w', version: 1, steps: {} } as unknown as WorkflowDefinition;
const running = (channel: string): RunRecord =>
  ({
    id: 'r1',
    terminal_state: false,
    run_phase: 'running',
    completed_steps: [],
    failed_steps: [],
    skipped_steps: [],
    in_progress_steps: ['work'],
    evidence: [],
    claims: { work: { deadline: null, holder: { by: 'someone', channel } } },
  }) as unknown as RunRecord;
const ended = {
  ...running('run'),
  terminal_state: true,
  in_progress_steps: [],
  claims: {},
  finalizer_ledger: { tidy: { status: 'pending', rank: 0 } },
} as unknown as RunRecord;
const said = (record: RunRecord, own: StopOwn): string | undefined =>
  cutLines(record, new Date(0), own, { workflow, first: undefined, endingSaid: true });
const first = (text: string | undefined): string => (text ?? '').split('\n')[1] ?? 'nothing';

describe('what a stop says was cut', () => {
  // Breaks, one per row: the named part of the condition is dropped.
  it.each([
    ['its own step', running('run'), { inCall: true, channel: 'run' }, 'Cut off:'],
    ['no call of its own', running('run'), { inCall: false, channel: 'run' }, 'nothing'],
    ["another command's claim", running('advance'), { inCall: true, channel: 'run' }, 'nothing'],
    ['an agent step named', running('agent'), agent('work'), 'Cut off:'],
    ["another agent's step", running('agent'), agent('other'), 'nothing'],
    ['its own cleanup', ended, { inCall: true, channel: 'run' }, 'Cleanup not started:'],
    ['a cleanup, no call of its own', ended, { inCall: false, channel: 'run' }, 'nothing'],
  ] as const)('%s', (_name, record, own, expected) => {
    expect(first(said(record, own))).toContain(expected);
  });
});

function agent(step: string): StopOwn {
  return { inCall: true, channel: 'agent', step };
}
