// workflow schema command — CP-3a-ii: prints the JSON Schema of workflow.yaml for the installed
// `@sensigo/realm` — the bytes of `docs/reference/workflow/workflow.schema.json` at that version, from
// the package itself (core's `workflowSchemaText`, the generator's one serialization). It reads no
// project, no realm.yaml, no store and no HOME, and makes no network call.
import { Command } from 'commander';
import { workflowSchemaText } from '@sensigo/realm/internal';

export const workflowSchemaCommand = new Command('schema')
  .description('Print the JSON Schema of workflow.yaml for this version of Realm')
  .action(() => {
    process.stdout.write(workflowSchemaText());
  });
