// get-workflow-schema tool — CP-3a-ii: the JSON Schema of workflow.yaml for the installed
// `@sensigo/realm` (core's `workflowSchemaFile`, the document `docs/reference/workflow/workflow.schema.json`
// is written from), for an assistant that has only MCP. Whole, or one part by name: seven parts are one
// node of the document each, at its place; `top` is the document with those seven nodes removed. The
// parts are the document's own objects, never re-shaped, so each serializes as that piece of the file.
// It names no workflow and no run, and reads no store.
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { DisclosureClass } from '@sensigo/realm';
import { workflowSchemaFile } from '@sensigo/realm/internal';
import {
  disclosureOfTool,
  toolContentOf,
  type WithDoorDisclosure,
  setForWorkflows,
  SAFE_TOOL_CONSTANT_RUNLESS,
} from '../render-reply.js';
import { toolMeta } from '../tool-annotations.js';
import { limitedTool, type WithCallerLimits } from './caller-limits.js';
import { boundedRefusal } from './refusal-format.js';

/** The parts, in the order the description and the docs name them. */
export const WORKFLOW_SCHEMA_PARTS = [
  'top',
  'steps:auto',
  'steps:agent',
  'steps:guard',
  'steps:finalizer',
  'steps:template',
  'trigger',
  'defs',
] as const;

/** A part's name. */
export type WorkflowSchemaPart = (typeof WORKFLOW_SCHEMA_PARTS)[number];

/** A node's place in the document: object keys, and an array's index. */
type Place = readonly (string | number)[];

/** The `steps` entry's schema: the template branch's `if`/`then`, and the `execution` chain's arms. */
const STEP_ENTRY: Place = ['properties', 'steps', 'additionalProperties'];

/** The place of the arm whose `if` names `kind` as the step's `execution`. */
function armPlace(document: Record<string, unknown>, kind: string): Place {
  const arms = nodeAt(document, [...STEP_ENTRY, 'else', 'allOf']);
  const at = Array.isArray(arms)
    ? arms.findIndex((arm) => {
        const named = nodeAt(arm, ['if', 'properties', 'execution', 'const']);
        return named === kind;
      })
    : -1;
  if (at === -1) throw new Error(`the schema has no step variant for execution '${kind}'`);
  return [...STEP_ENTRY, 'else', 'allOf', at, 'then'];
}

/** The node at `place`, or undefined. */
function nodeAt(node: unknown, place: Place): unknown {
  let at = node;
  for (const key of place) {
    if (at === null || typeof at !== 'object') return undefined;
    at = (at as Record<string | number, unknown>)[key];
  }
  return at;
}

/** `node` without the key at `place`: copied along the place only; every other node is shared. */
function without(node: unknown, place: Place): unknown {
  const [key, ...rest] = place;
  if (key === undefined || node === null || typeof node !== 'object') return node;
  const copy = (
    Array.isArray(node) ? [...(node as unknown[])] : { ...(node as Record<string, unknown>) }
  ) as Record<string | number, unknown>;
  if (rest.length === 0) delete copy[key];
  else copy[key] = without(copy[key], rest);
  return copy;
}

/** The seven single-node parts' places in `document`. */
export function workflowSchemaPlaces(
  document: Record<string, unknown>,
): Record<Exclude<WorkflowSchemaPart, 'top'>, Place> {
  return {
    'steps:auto': armPlace(document, 'auto'),
    'steps:agent': armPlace(document, 'agent'),
    'steps:guard': armPlace(document, 'guard'),
    'steps:finalizer': armPlace(document, 'finalizer'),
    'steps:template': [...STEP_ENTRY, 'then'],
    trigger: ['properties', 'trigger'],
    defs: ['$defs'],
  };
}

/** One part of `document`: its node at its place, or, for `top`, the document without the seven. */
export function workflowSchemaPart(
  document: Record<string, unknown>,
  part: WorkflowSchemaPart,
): Record<string, unknown> {
  const places = workflowSchemaPlaces(document);
  if (part === 'top') {
    return Object.values(places).reduce<unknown>(
      (rest, place) => without(rest, place),
      document,
    ) as Record<string, unknown>;
  }
  return nodeAt(document, places[part]) as Record<string, unknown>;
}

/** The tool's reply: the document or one part of it; `warnings` carries the composer's overflow line. */
export interface WorkflowSchemaResult {
  status: 'ok';
  part?: WorkflowSchemaPart;
  schema: Record<string, unknown>;
  warnings?: string[];
}

/** The reply's class table: Realm's own document, passed through untouched (`fact`, as the protocol's
 *  `steps` and `params_schema`); the overflow line is `bounded`, as every tool's `warnings`. */
export const WORKFLOW_SCHEMA_TABLE = {
  status: 'fact',
  part: 'fact',
  schema: 'fact',
  warnings: 'bounded',
} as const satisfies Record<keyof WorkflowSchemaResult, DisclosureClass>;

/** The whole document's way out, appended to the overflow line (the guard arm's per-tool tail). */
export const WORKFLOW_SCHEMA_WAY_OUT =
  ' Ask for one part (part: top, steps:auto, steps:agent, steps:guard, steps:finalizer, steps:template, trigger or defs) to stay under it.';

/** The tool's description on `tools/list`. */
export const WORKFLOW_SCHEMA_DESCRIPTION =
  'Read the JSON Schema of workflow.yaml for this version of Realm: every field, every word list, which keys a step of each kind may carry and which keys need another. Ask for one part — part: top, steps:auto, steps:agent, steps:guard, steps:finalizer, steps:template, trigger or defs — to stay under the reply limit; without part, the whole document, which is past the limit, so its reply opens with a warning line. Read it before writing a workflow file for realm workflow register; create_workflow takes its own, smaller shape, described by its parameters.';

/** Business logic for the get_workflow_schema tool: the installed core's document, or one part. */
export function handleGetWorkflowSchema(args: {
  part?: WorkflowSchemaPart | undefined;
}): WorkflowSchemaResult {
  const document = workflowSchemaFile();
  if (args.part === undefined) return { status: 'ok', schema: document };
  return { status: 'ok', part: args.part, schema: workflowSchemaPart(document, args.part) };
}

/** Registers the get_workflow_schema MCP tool on the server. */
export function registerGetWorkflowSchema(
  server: McpServer,
  opts: WithDoorDisclosure & WithCallerLimits,
): void {
  const door = disclosureOfTool(opts);
  server.registerTool(
    'get_workflow_schema',
    {
      ...toolMeta('get_workflow_schema'),
      description: WORKFLOW_SCHEMA_DESCRIPTION,
      inputSchema: boundedRefusal(z.object({ part: z.enum(WORKFLOW_SCHEMA_PARTS).optional() })),
    },
    limitedTool(
      'get_workflow_schema',
      opts,
      async (args) =>
        toolContentOf(
          { ...handleGetWorkflowSchema(args) },
          {
            // About no workflow: the set for none (the process-wide union), as an empty list's.
            set: await setForWorkflows(door, []),
            audience: 'agent',
            table: WORKFLOW_SCHEMA_TABLE,
          },
          undefined,
          // No plan cuts the document; the whole leaves whole with the overflow line and this way out.
          args.part === undefined ? WORKFLOW_SCHEMA_WAY_OUT : undefined,
        ),
      async (err) => {
        throw err;
      },
      SAFE_TOOL_CONSTANT_RUNLESS,
    ),
  );
}
