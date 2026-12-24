#!/usr/bin/env node
// scripts/generate-workflow-schema.mjs — CP-3a-i: the published JSON Schema of workflow.yaml, read
// from the BUILT core (`packages/core/dist/workflow/workflow-schema.js`), never from the `.ts` text.
// Writes `docs/reference/workflow/workflow.schema.json`: the module's `workflowSchemaFile()`, draft
// 2020-12, built from the lists the loader checks files against, as the module's `workflowSchemaText()`
// serializes it — the one serialization `realm workflow schema` prints (CP-3a-ii). A second run
// changes nothing.
// Usage: node scripts/generate-workflow-schema.mjs [--out <dir>] (default: docs/reference/workflow).
// After `npm run build`, `npm run docs:schema` regenerates it with the run-state files.

import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
let outDir = join(ROOT, 'docs/reference/workflow');
if (args.length === 2 && args[0] === '--out') outDir = resolve(args[1]);
else if (args.length !== 0) {
  console.error('usage: node scripts/generate-workflow-schema.mjs [--out <dir>]');
  process.exit(2);
}
const MODULE = join(ROOT, 'packages/core/dist/workflow/workflow-schema.js');
if (!existsSync(MODULE)) {
  console.error(`${MODULE} does not exist: run \`npm run build\` first`);
  process.exit(1);
}
const SCHEMA = 'workflow.schema.json';
let schema;
let text;
try {
  const built = await import(pathToFileURL(MODULE).href);
  schema = built.workflowSchemaFile();
  text = built.workflowSchemaText();
} catch (err) {
  console.error(
    `${SCHEMA}: the tree cannot be rendered: ${err instanceof Error ? err.message : err}`,
  );
  process.exit(1);
}
writeFileSync(join(outDir, SCHEMA), text);
// The step kinds of the `execution` chain, and the template reference.
const variants = schema.properties.steps.additionalProperties.else.allOf.length + 1;
console.log(
  `${SCHEMA}: ${Object.keys(schema.properties).length} top-level fields, ${variants} step variants, ${Object.keys(schema.$defs).length} definitions`,
);
