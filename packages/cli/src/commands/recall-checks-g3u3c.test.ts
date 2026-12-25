// recall-checks-g3u3c.test.ts — gap 3, unit 3c: a mistake in a lookup is caught when the workflow
// loads, through the BUILT `realm workflow validate`. Checks 1 to 3 of
// plans/memory-recall/brief-unit-3c.md.
//
// Every assertion carries (a) the change that turns it red and (b) what it prints.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
const SENDER = 'run.params.sender';
const FROM_AI = 'context.resources.read_ticket.email';

let scratch = '';
beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'realm-recall-checks-'));
});
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

interface Author {
  memory?: string;
  name?: string;
  /** Where the lookup reads its key. */
  key?: string;
  /** Where the saving step reads its key. */
  savedKey?: string;
  /** Lines beside `recall` on the lookup's step. */
  beside?: string[];
}

/** An AI reads the ticket, a step looks the sender's offers up, and an AI decides one and saves it. */
const workflow = (a: Author): string => `id: support
name: Support
version: 1
params_schema:
  type: object
  properties: { sender: { type: string } }
  required: [sender]
steps:
  read_ticket:
    description: Read the message.
    execution: agent
    prompt: Read the message.
    input_schema:
      type: object
      properties: { email: { type: string } }
      required: [email]
      additionalProperties: false
  recall_offers:
    description: Look up earlier offers.
    execution: auto
    depends_on: [read_ticket]
${(a.beside ?? []).map((l) => `    ${l}\n`).join('')}\
    recall:
      memory: ${a.memory ?? 'offers'}
      key: { ${a.name ?? 'customer_email'}: ${a.key ?? SENDER} }
      within_days: 90
  decide:
    description: Decide the discount.
    execution: agent
    depends_on: [recall_offers]
    prompt: Decide the discount.
    input_schema:
      type: object
      properties: { percent: { type: number } }
      required: [percent]
    remember:
      as: offers
      key: { customer_email: ${a.savedKey ?? SENDER} }
      keep_days: 365
`;

/** What `realm workflow validate` says about the author's file: its exit code, and its findings. */
function validate(author: Author = {}): { code: number | null; says: string[] } {
  const file = join(scratch, 'workflow.yaml');
  writeFileSync(file, workflow(author));
  const r = spawnSync(process.execPath, [CLI, 'workflow', 'validate', file], {
    cwd: scratch,
    encoding: 'utf8',
    env: { PATH: process.env['PATH'] ?? '', HOME: scratch, NO_COLOR: '1' },
  });
  const found = (r.stderr + r.stdout).split('\n').filter((l) => /^(⚠|Invalid)/.test(l));
  return { code: r.status, says: found.map((l) => l.replace(/ \(line \d+\)$/, '')) };
}
const refusal = (words: string) => ({
  code: 1,
  says: [`Invalid workflow: Step 'recall_offers': ${words}`],
});

describe(
  'a lookup held against the rest of the workflow (gap 3, unit 3c)',
  { timeout: 60_000 },
  () => {
    it('check 1: the right file loads clean, its key read from the sender field', () => {
      // (a) red when any check of the lookup refuses or warns about a right file; (b) prints what
      // validate said.
      expect(validate()).toEqual({ code: 0, says: [] });
    });

    it('check 1: a memory no step saves is refused, with the names that are saved', () => {
      // (a) red when the lookup's memory is not looked for among the saved ones; (b) prints them.
      expect(validate({ memory: 'offer' })).toEqual(
        refusal(
          "no step in this workflow saves a memory called 'offer'. Saved here: 'offers'. Correct " +
            "'recall.memory', or add 'remember' to the step that should save it.",
        ),
      );
    });

    it('check 1: a key name the saving step does not use is refused, with both', () => {
      // (a) red when the key names are not compared; (b) prints them.
      expect(validate({ name: 'email' })).toEqual(
        refusal(
          "'recall.key' uses 'email', but 'offers' is saved under 'customer_email'. Use the same " +
            'names, or the lookup never finds anything.',
        ),
      );
    });

    it('check 1: a key path that names no step is refused', () => {
      // (a) red when the lookup's key paths are not judged; (b) prints them.
      expect(validate({ key: 'context.resources.read_tickt.email' })).toEqual({
        code: 1,
        says: [
          "⚠ Step 'recall_offers': recall 'offers' key 'customer_email' reads " +
            "'context.resources.read_tickt.email', but the workflow has no step 'read_tickt'. Did " +
            "you mean 'read_ticket'?",
          "Invalid: 1 warning, 1 escalated to an error by policy: RECALL_PATH_UNRESOLVABLE 'key.customer_email'",
        ],
      });
    });

    it('check 2: a key read from an AI step warns once in the lookup, once where it is saved', () => {
      const warning = (step: string, then: string): string =>
        `⚠ Step '${step}': the key 'customer_email' comes from the AI step 'read_ticket'. A customer ` +
        `can write someone else's address in a message, and ${then}. Take the key from a field the ` +
        "sender can't write, such as the mail's sender address.";
      // (a) red when every step is treated as not an AI step, or one of the two blocks is not looked
      // at; (b) prints what validate said.
      expect({
        lookup: validate({ key: FROM_AI }),
        saving: validate({ savedKey: FROM_AI }),
      }).toEqual({
        lookup: {
          code: 0,
          says: [warning('recall_offers', "this run would then find that person's entries")],
        },
        saving: {
          code: 0,
          says: [warning('decide', 'this entry would then be saved under that person')],
        },
      });
    });

    // Check 3: the settings that do nothing on a lookup, each a row of core's `NOT_BESIDE_RECALL`.
    // (a) each is red when its own row is taken out of that table; (b) prints what validate said.
    it.each([
      [
        'input_map: { a: run.params.sender }',
        "'input_map' does nothing beside 'recall', which reads only its own 'key'. Remove it, or move it to a step with 'handler' or 'uses_service'.",
      ],
      [
        'config: { a: 1 }',
        "'config' does nothing beside 'recall': it is handed to a handler or a service, and this step calls neither. Remove it, or move it to a step with 'handler' or 'uses_service'.",
      ],
      [
        'service_method: fetch',
        "'service_method' does nothing beside 'recall': it says how to call a service, and this step calls none. Remove it, or move it to a step with 'uses_service'.",
      ],
      [
        'operation: get',
        "'operation' does nothing beside 'recall': it says what to ask of a service, and this step calls none. Remove it, or move it to a step with 'uses_service'.",
      ],
      [
        'prompt: Look it up.',
        "'prompt' is what an AI step sends its model, and Realm runs 'recall' itself. Remove it, or move it to the agent step it is for.",
      ],
      [
        'max_tool_calls: 1',
        "'max_tool_calls' does nothing beside 'recall': it limits an AI step's tool calls, and this step makes none. Remove it, or move it to the agent step it is for.",
      ],
      [
        'max_fan_out: 1',
        "'max_fan_out' does nothing beside 'recall': it limits an AI step's tool calls, and this step makes none. Remove it, or move it to the agent step it is for.",
      ],
      [
        'input_schema: { type: object }',
        "'input_schema' checks an input that 'recall' doesn't read, so it could only stop the lookup. Remove it, or move it to the step whose input it describes.",
      ],
      [
        'instructions: Show the offers.',
        "'instructions' tells an assistant how to put a question to a person, and this step asks no one. Remove it, or add 'trust: human_confirmed' if someone should confirm the lookup.",
      ],
    ])('check 3: `%s` beside `recall` is refused with its remedy', (setting, words) => {
      expect(validate({ beside: [setting] })).toEqual(refusal(words));
    });

    it('check 3: `instructions` loads on a lookup that asks a person to confirm it', () => {
      // (a) red when `instructions` is refused whether or not the step asks someone; (b) prints it.
      expect(
        validate({ beside: ['trust: human_confirmed', "instructions: 'Show the offers.'"] }),
      ).toEqual({ code: 0, says: [] });
    });
  },
);
