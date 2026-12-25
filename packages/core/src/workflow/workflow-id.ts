// workflow-id.ts — the character Realm keeps in a workflow's `id`. `/` is reserved for a project's name
// in front of the workflow's (`shop-b/support`), so an author's own `id` that contains it gets one
// warning now, and a later release refuses it. Only a file (or text) being loaded is judged: a copy
// already registered keeps running with no word.
import { capText } from '../utils/redaction.js';
import { resolveSeverity, type LoaderWarning } from './diagnostics.js';
import type { SourcePositionMap } from './source-positions.js';

/** The character kept for a project's name in front of a workflow's. */
const RESERVED = '/';

/** The warning for an `id` that contains the reserved character; none for an `id` that is not text. */
export function checkWorkflowId(id: unknown, sourceMap: SourcePositionMap): LoaderWarning[] {
  if (typeof id !== 'string' || !id.includes(RESERVED)) return [];
  const at = sourceMap.posOf(['id']);
  const line = at === undefined ? '' : ` (line ${at.line})`;
  return [
    {
      code: 'ID_RESERVED_CHARACTER',
      severity: resolveSeverity('ID_RESERVED_CHARACTER'),
      message:
        `The id '${capText(id)}' contains '${RESERVED}'${line}. Realm keeps '${RESERVED}' for a ` +
        `project's name in front of a workflow's, and a later release will refuse it here. Use ` +
        `another character, such as '-'. Under the new id the workflow starts fresh: open runs and ` +
        `saved memory stay with the old one.`,
      scope: 'workflow',
      id,
      key: 'id',
      ...(at !== undefined
        ? { line: at.line, column: at.column, endLine: at.endLine, endColumn: at.endColumn }
        : {}),
    },
  ];
}
