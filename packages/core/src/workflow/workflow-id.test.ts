// workflow-id.test.ts — the reserved `/` in a workflow's `id`: one warning with its own code and
// position, and an `id` that is not text gets only the type finding.
import { describe, expect, it } from 'vitest';
import { loadWorkflowFromStringWithDiagnostics } from './yaml-loader.js';

const warningsOf = (id: string) =>
  loadWorkflowFromStringWithDiagnostics(
    `name: Support\nid: ${id}\nversion: 1\nsteps:\n  ask:\n    description: Ask.\n    execution: agent\n`,
  ).warnings.map(({ message: _message, ...facts }) => facts);

describe("the reserved character in a workflow's id", () => {
  it('a `/` in the id gives one warning at the id key; an id that is a list with one does not', () => {
    // (1) red when the check is removed, points elsewhere, or judges an id that is not text;
    // (2) prints each warning's facts.
    expect({ slash: warningsOf('team/support'), list: warningsOf('[team/support]') }).toEqual({
      slash: [
        {
          code: 'ID_RESERVED_CHARACTER',
          severity: 'warn',
          scope: 'workflow',
          id: 'team/support',
          key: 'id',
          line: 2,
          column: 1,
          endLine: 2,
          endColumn: 3,
        },
      ],
      list: [
        {
          code: 'FIELD_TYPE_MISMATCH',
          severity: 'error',
          scope: 'workflow',
          key: 'id',
          line: 2,
          column: 1,
          endLine: 2,
          endColumn: 3,
        },
      ],
    });
  });
});
