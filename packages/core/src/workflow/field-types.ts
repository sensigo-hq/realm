// field-types.ts — a value whose type is not the one its reference page gives it (#651, unit 651-L).
//
// `id: 5`, a step's `idempotent: "yes"` or `config: x` gets ONE finding, `FIELD_TYPE_MISMATCH`, an
// error: validate, register and watch refuse the file (0.51.0 warned first); run, test, agent and
// listen print it and go on. It names the field, the type its reference page gives it, the kind the
// file has and the line. The same family carries the tool-server table's two promises: an
// `mcp_servers` entry has a `command`, and its `transport` is `stdio`.
//
// The kind words are template-check's (`typeWord`), so one value reads the same in every finding:
// a YAML date is "a date", a null "empty", binary data "a map". A value is the documented type
// exactly when its kind word IS that type's word, so a message can never say "must be a map, not a
// map".
import type { ExecutionMode } from '../types/workflow-definition.js';
import { capText } from '../utils/redaction.js';
import { resolveSeverity, type LoaderWarning } from './diagnostics.js';
import type { SourcePosition, SourcePositionMap } from './source-positions.js';
import { prohibitedKeysFor } from './step-key-registry.js';
import { judgesInstructionsAsText, typeWord } from './template-check.js';

type Obj = Record<string, unknown>;
/** The types the reference pages give the checked fields, in the message's words. */
type Documented = 'a string' | 'a map' | 'true or false';

const has = (o: Obj, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
/** A map whose keys are walked: not binary data, which `typeWord` also calls "a map". */
const isWalkable = (v: unknown): v is Obj => kindOf(v) === 'a map' && !ArrayBuffer.isView(v);

/** The kind of a value, in the message's words. */
export function kindOf(value: unknown): string {
  return typeof value === 'string' ? 'a string' : typeWord(value);
}

/** The top-level fields, each with the type `top-level-fields.md` gives it. */
const TOP_LEVEL: ReadonlyArray<readonly [string, Documented]> = [
  ['id', 'a string'],
  ['name', 'a string'],
  ['description', 'a string'],
  ['profiles_dir', 'a string'],
  ['protocol', 'a map'],
  ['templates', 'a map'],
  ['services', 'a map'],
];

/** A step's fields, each with the type `step-fields.md` gives it. `gate.owner` is checked apart. */
const STEP_FIELDS: ReadonlyArray<readonly [string, Documented]> = [
  ['description', 'a string'],
  ['abort_message', 'a string'],
  ['instructions', 'a string'],
  ['agent_profile', 'a string'],
  ['handler', 'a string'],
  ['config', 'a map'],
  ['idempotent', 'true or false'],
  ['input_map', 'a map'],
];

function finding(
  message: string,
  scope: 'workflow' | 'step',
  key: string,
  at: SourcePosition | undefined,
  names: { id?: string | undefined; step?: string | undefined },
  code: 'FIELD_TYPE_MISMATCH' | 'TOOLS_NOT_A_LIST' = 'FIELD_TYPE_MISMATCH',
): LoaderWarning {
  const w: LoaderWarning = {
    code,
    severity: resolveSeverity(code),
    message,
    scope,
    key,
  };
  if (names.id !== undefined) w.id = names.id;
  if (names.step !== undefined) w.step = names.step;
  // All four or none, from the same lookup the message's clause used.
  if (at !== undefined) {
    w.line = at.line;
    w.column = at.column;
    w.endLine = at.endLine;
    w.endColumn = at.endColumn;
  }
  return w;
}

/** ` (line N)`, the key's own line, or nothing when the key cannot be placed. */
const lineClause = (at: SourcePosition | undefined): string =>
  at === undefined ? '' : ` (line ${at.line})`;

/**
 * The top-level fields and the tool-server entries. A child of a mistyped parent is not checked
 * (`protocol: x` gives one finding, never a second for `quick_start`); an `mcp_servers` that is not
 * a list, and an entry that is not a map, are left to the loader's other checks.
 */
export function checkWorkflowFieldTypes(doc: Obj, sourceMap: SourcePositionMap): LoaderWarning[] {
  const findings: LoaderWarning[] = [];
  const id = typeof doc['id'] === 'string' ? doc['id'] : undefined;
  const mismatch = (path: readonly string[], value: unknown, expected: Documented): void => {
    const kind = kindOf(value);
    if (kind === expected) return;
    const at = sourceMap.posOf(path);
    const shown = path.map(capText).join('.');
    findings.push(
      finding(
        `'${shown}' must be ${expected}, not ${kind}${lineClause(at)}`,
        'workflow',
        shown,
        at,
        { id },
      ),
    );
  };

  for (const [field, expected] of TOP_LEVEL) {
    if (!has(doc, field)) continue;
    mismatch([field], doc[field], expected);
    const value = doc[field];
    if (!isWalkable(value)) continue;
    if (field === 'protocol' && has(value, 'quick_start')) {
      mismatch(['protocol', 'quick_start'], value['quick_start'], 'a string');
    }
    if (field === 'services') {
      for (const [name, entry] of Object.entries(value)) {
        mismatch(['services', name], entry, 'a map');
      }
    }
  }

  const servers = doc['mcp_servers'];
  if (Array.isArray(servers)) {
    servers.forEach((entry: unknown, i) => {
      if (!isWalkable(entry)) return;
      const server = entry;
      const n = i + 1;
      const named = typeof server['id'] === 'string' ? capText(server['id']) : undefined;
      const who = named !== undefined ? `mcp_servers '${named}'` : `mcp_servers entry ${n}`;
      const keyOf = (field: string): string =>
        named !== undefined ? `mcp_servers.${named}.${field}` : `mcp_servers[${n}].${field}`;
      const push = (message: string, field: string, at: SourcePosition | undefined): void => {
        findings.push(
          finding(`${who}: ${message}${lineClause(at)}`, 'workflow', keyOf(field), at, { id }),
        );
      };
      if (has(server, 'transport')) {
        const transport = server['transport'];
        const at = sourceMap.posOf(['mcp_servers', String(i), 'transport']);
        if (typeof transport !== 'string') {
          push(`'transport' must be a string, not ${kindOf(transport)}`, 'transport', at);
        } else if (transport !== 'stdio') {
          push(`'transport' must be stdio, not '${capText(transport)}'`, 'transport', at);
        }
      }
      if (!has(server, 'command')) {
        // The entry's own line: there is no key to point at.
        push(`missing 'command'`, 'command', sourceMap.posOf(['mcp_servers', String(i)]));
      } else if (typeof server['command'] !== 'string') {
        const at = sourceMap.posOf(['mcp_servers', String(i), 'command']);
        push(`'command' must be a string, not ${kindOf(server['command'])}`, 'command', at);
      }
    });
  }
  return findings;
}

/**
 * One step's fields, cited at the step's line as `retry.on_timeout`'s refusal is. Two values get no
 * finding here because another check already gives them their one: a key the step's kind prohibits
 * (the registry's refusal names the real problem), and an `instructions` that template-check judges
 * as text (`TEMPLATED_FIELD_NOT_TEXT`). `gate.owner` on a gate block the loader refuses does get
 * its finding, beside the refusal: it is an error, and a refused block still gets its keys' errors
 * (fix 2 correction 1).
 */
export function checkStepFieldTypes(
  stepName: string,
  step: Obj,
  ctx: {
    kind: ExecutionMode | undefined;
    workflowId: string | undefined;
    sourceMap: SourcePositionMap;
  },
): LoaderWarning[] {
  const findings: LoaderWarning[] = [];
  const at = ctx.sourceMap.posOf(['steps', stepName]);
  const clause = at === undefined ? '' : ` (step at line ${at.line})`;
  const prohibited = ctx.kind === undefined ? [] : prohibitedKeysFor(ctx.kind);
  const mismatch = (field: string, value: unknown, expected: Documented): void => {
    const kind = kindOf(value);
    if (kind === expected) return;
    findings.push(
      finding(
        `Step '${capText(stepName)}': '${field}' must be ${expected}, not ${kind}${clause}`,
        'step',
        field,
        at,
        { id: ctx.workflowId, step: stepName },
      ),
    );
  };

  for (const [field, expected] of STEP_FIELDS) {
    if (!has(step, field) || prohibited.includes(field)) continue;
    if (field === 'instructions' && judgesInstructionsAsText(step)) continue;
    mismatch(field, step[field], expected);
  }
  const gate = step['gate'];
  if (isWalkable(gate) && has(gate, 'owner')) {
    mismatch('gate.owner', gate['owner'], 'a string');
  }
  // On any other step the loader refuses `tools` itself. Empty means no tools.
  const tools = step['tools'];
  const canHaveTools = ctx.kind === 'agent' && step['handler'] === undefined;
  if (canHaveTools && has(step, 'tools') && tools !== null && !Array.isArray(tools)) {
    const isOneTool = typeof tools === 'string' && /^[\w./-]+:[\w./-]+$/.test(tools);
    findings.push(
      finding(
        `Step '${capText(stepName)}': 'tools' must be a list, not ${kindOf(tools)}; realm agent ` +
          `can't use it like this. ` +
          (isOneTool
            ? `Write tools: [${capText(tools)}]. `
            : 'Write a list, such as tools: [server_id:tool_name]. ') +
          `From 0.53.0 on, validate, register and watch refuse it${clause}`,
        'step',
        'tools',
        at,
        { id: ctx.workflowId, step: stepName },
        'TOOLS_NOT_A_LIST',
      ),
    );
  }
  return findings;
}
