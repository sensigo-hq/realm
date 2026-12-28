// openai-provider.test.ts — Tests for OpenAIProvider callStep and callStepWithTools.
// All tests mock the openai package — no real API calls are made.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import OpenAI from 'openai';
import { OpenAIProvider, OPENAI_DEFAULT_BASE_URL } from './openai-provider.js';
import { WorkflowError } from '@sensigo/realm';
import { CLASS_B_NO_TEXT_MARKER, setAdditionalRedactionValues } from './agent-utils.js';
import { leakedForms } from '../test-support/redaction-oracle.js';
import type { ToolDefinition } from '../mcp/mcp-extensions.js';

// ---------- shared mock for the openai package ----------------------------
// mockCreate is captured here so each test can configure it via mockResolvedValueOnce.
const mockCreate = vi.fn();
vi.mock('openai', () => ({
  default: vi.fn().mockImplementation(function () {
    return { chat: { completions: { create: mockCreate } } };
  }),
}));

// ---------- response builders ---------------------------------------------

function makeToolCallResponse(
  calls: Array<{ id: string; name: string; args?: Record<string, unknown> }>,
) {
  return {
    choices: [
      {
        message: {
          role: 'assistant',
          content: null,
          tool_calls: calls.map((c) => ({
            id: c.id,
            type: 'function',
            function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
          })),
        },
      },
    ],
  };
}

function makeTextResponse(content: string) {
  return {
    choices: [{ message: { role: 'assistant', content, tool_calls: undefined } }],
  };
}

// ---------- helpers -------------------------------------------------------

const NOOP_EXECUTOR = async () => ({});

function oneTool(id = 'srv:op'): ToolDefinition {
  const colonIdx = id.indexOf(':');
  return {
    id,
    serverId: id.slice(0, colonIdx),
    name: id.slice(colonIdx + 1),
    description: 'A tool',
    inputSchema: {},
  };
}

// =========================================================================
// callStep tests
// =========================================================================
describe('OpenAIProvider.callStep', () => {
  beforeEach(() => {
    mockCreate.mockReset();
  });

  it('returns parsed JSON from the model response', async () => {
    mockCreate.mockResolvedValueOnce(makeTextResponse('{"result":"ok"}'));
    const provider = new OpenAIProvider('gpt-4o');
    const result = await provider.callStep('step prompt');
    expect(result).toEqual({ result: 'ok' });
  });

  it('retries once on non-JSON response and returns valid JSON on retry', async () => {
    mockCreate
      .mockResolvedValueOnce(makeTextResponse('not JSON'))
      .mockResolvedValueOnce(makeTextResponse('{"result":"ok"}'));
    const provider = new OpenAIProvider('gpt-4o');
    const result = await provider.callStep('step prompt');
    expect(result).toEqual({ result: 'ok' });
    expect(mockCreate).toHaveBeenCalledTimes(2);
  });

  it('uses response_format json_object (no regression from callStepWithTools changes)', async () => {
    mockCreate.mockResolvedValueOnce(makeTextResponse('{"x":1}'));
    const provider = new OpenAIProvider('gpt-4o');
    await provider.callStep('prompt');
    expect(mockCreate.mock.calls[0]![0]).toMatchObject({
      response_format: { type: 'json_object' },
    });
  });

  it('callStep with --base-url: response_format is NOT sent to compat endpoints', async () => {
    mockCreate.mockResolvedValueOnce(makeTextResponse('{"x":1}'));
    const provider = new OpenAIProvider('gpt-4o', 'https://compat.endpoint.com');
    await provider.callStep('prompt');
    expect(mockCreate.mock.calls[0]![0]).not.toHaveProperty('response_format');
  });

  // -----------------------------------------------------------------------
  // Correction D2: redaction symmetry — mirrors the AnthropicProvider redaction test.
  // -----------------------------------------------------------------------
  it('redaction: a failure-path model string containing a secret is redacted in the thrown error', async () => {
    vi.stubEnv('OPENAI_TEST_SECRET', 'super-secret-value-123');
    mockCreate
      .mockResolvedValueOnce(makeTextResponse('leak super-secret-value-123 here, not JSON'))
      .mockResolvedValueOnce(makeTextResponse('leak super-secret-value-123 here again, not JSON'));
    const provider = new OpenAIProvider('gpt-4o');
    const err = await provider.callStep('prompt').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    const message = (err as Error).message;
    expect(message).not.toContain('super-secret-value-123');
    expect(message).toContain('[REDACTED]');
    vi.unstubAllEnvs();
  });
});

// =========================================================================
// callStepWithTools tests
// =========================================================================
describe('OpenAIProvider.callStepWithTools', () => {
  beforeEach(() => {
    mockCreate.mockReset();
  });

  // -----------------------------------------------------------------------
  // 1. Basic tool call loop
  // -----------------------------------------------------------------------
  it('tool call loop: executor called → result appended → LLM returns final JSON', async () => {
    const executor = vi.fn().mockResolvedValue({ content: 'file data' });
    mockCreate
      .mockResolvedValueOnce(
        makeToolCallResponse([{ id: 'call_abc', name: 'get_file', args: { path: 'README.md' } }]),
      )
      .mockResolvedValueOnce(makeTextResponse('{"summary":"ok"}'));

    const provider = new OpenAIProvider('gpt-4o');
    const result = await provider.callStepWithTools(
      'prompt',
      [oneTool('github:get_file')],
      executor,
      {},
    );

    expect(result.output).toEqual({ summary: 'ok' });
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0]!.tool).toBe('get_file');
    expect(result.toolCalls[0]!.server_id).toBe('github');
    expect(executor).toHaveBeenCalledWith('github:get_file', { path: 'README.md' });
  });

  // -----------------------------------------------------------------------
  // 2. max_tool_calls reached → final extraction fires → valid JSON returned
  // -----------------------------------------------------------------------
  it('max_tool_calls reached → final extraction prompt sent → returns output', async () => {
    const executor = vi.fn().mockResolvedValue('data');
    mockCreate
      .mockResolvedValueOnce(makeToolCallResponse([{ id: 'c1', name: 'op' }]))
      .mockResolvedValueOnce(makeTextResponse('{"answer":"done"}'));

    const provider = new OpenAIProvider('gpt-4o');
    const result = await provider.callStepWithTools('prompt', [oneTool()], executor, {
      maxToolCalls: 1,
    });

    expect(result.output).toEqual({ answer: 'done' });
    // Verify the final extraction user message was appended before the second API call
    const secondCallMsgs = mockCreate.mock.calls[1]![0].messages as Array<{
      role: string;
      content: string;
    }>;
    const userMsgs = secondCallMsgs.filter((m) => m.role === 'user');
    expect(userMsgs.at(-1)?.content).toContain('maximum number of tool calls');
  });

  // -----------------------------------------------------------------------
  // 3. issue #224 (D4 §4): performFinalExtraction no longer gates on schema conformance — that's
  // the engine Ajv validators' job (and the in-conversation correction loop's, before this point
  // is ever reached). A parseable-but-schema-invalid final answer is now RETURNED as best-effort,
  // never thrown — this UNIFIES OpenAI onto Anthropic's pre-existing posture (see the twin test
  // in anthropic-provider.test.ts, "final extraction produces no usable object"). Only a genuine
  // PARSE failure (no usable object at all) still throws — see test 3b below.
  // -----------------------------------------------------------------------
  it('max_tool_calls reached, parseable-but-schema-invalid final answer → RETURNS best-effort, never throws', async () => {
    const schema = { required: ['answer', 'confidence'] };
    const executor = vi.fn().mockResolvedValue('data');
    mockCreate
      .mockResolvedValueOnce(makeToolCallResponse([{ id: 'c1', name: 'op' }]))
      .mockResolvedValueOnce(makeTextResponse('{"answer":"yes"}')); // 'confidence' missing

    const provider = new OpenAIProvider('gpt-4o');
    const result = await provider.callStepWithTools('prompt', [oneTool()], executor, {
      maxToolCalls: 1,
      inputSchema: schema,
    });

    expect(result.output).toEqual({ answer: 'yes' });
  });

  // -----------------------------------------------------------------------
  // 3b. The one remaining throw class — a genuinely unparseable final answer.
  // -----------------------------------------------------------------------
  it('max_tool_calls reached, no usable JSON object at all → throws ENGINE_STEP_FAILED', async () => {
    const executor = vi.fn().mockResolvedValue('data');
    mockCreate
      .mockResolvedValueOnce(makeToolCallResponse([{ id: 'c1', name: 'op' }]))
      .mockResolvedValueOnce(makeTextResponse('I was unable to determine a final answer.'));

    const provider = new OpenAIProvider('gpt-4o');
    const err = await provider
      .callStepWithTools('prompt', [oneTool()], executor, { maxToolCalls: 1 })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(WorkflowError);
    expect((err as WorkflowError).code).toBe('ENGINE_STEP_FAILED');
  });

  // -----------------------------------------------------------------------
  // 4. Tool timeout → error as tool result with tool_call_id echoed → slot consumed
  // -----------------------------------------------------------------------
  it('tool timeout fires → error result with tool_call_id echoed → slot consumed → loop completes', async () => {
    // Use a very short real timeout (1ms) rather than fake timers to avoid complexity.
    const hangingExecutor = vi.fn().mockReturnValue(new Promise<unknown>(() => {}));
    mockCreate
      .mockResolvedValueOnce(makeToolCallResponse([{ id: 'tc_timeout', name: 'op' }]))
      .mockResolvedValueOnce(makeTextResponse('{"done":true}'));

    const provider = new OpenAIProvider('gpt-4o');
    const result = await provider.callStepWithTools('p', [oneTool()], hangingExecutor, {
      toolTimeoutMs: 1, // fires after 1ms real time
      maxToolCalls: 1,
    });

    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0]!.error).toBeDefined();

    const msgs = mockCreate.mock.calls[1]![0].messages as Array<Record<string, unknown>>;
    const toolMsg = msgs.find((m) => m['role'] === 'tool') as Record<string, unknown>;
    expect(toolMsg['tool_call_id']).toBe('tc_timeout');
    expect(String(toolMsg['content'])).toMatch(/Error:/);
  });

  // -----------------------------------------------------------------------
  // 5. Errored tool call → error appended as tool result → loop continues (not thrown)
  // -----------------------------------------------------------------------
  it('errored tool call: executor throws → error appended as tool result → loop continues', async () => {
    const failExecutor = vi.fn().mockRejectedValue(new Error('upstream failure'));
    mockCreate
      .mockResolvedValueOnce(makeToolCallResponse([{ id: 'c1', name: 'op' }]))
      .mockResolvedValueOnce(makeTextResponse('{"result":"ok"}'));

    const provider = new OpenAIProvider('gpt-4o');
    const result = await provider.callStepWithTools('prompt', [oneTool()], failExecutor, {});

    expect(result.output).toEqual({ result: 'ok' });
    expect(result.toolCalls[0]!.error).toBe('upstream failure');
    expect(result.toolCalls[0]!.result).toBeNull();
  });

  // -----------------------------------------------------------------------
  // 6. tool_call_id round-trip — captured verbatim, echoed in tool response
  // -----------------------------------------------------------------------
  it('tool_call_id is captured verbatim and echoed in the tool response message', async () => {
    const verbatimId = 'call_xyz_very_specific_12345';
    const executor = vi.fn().mockResolvedValue('result');
    mockCreate
      .mockResolvedValueOnce(makeToolCallResponse([{ id: verbatimId, name: 'op' }]))
      .mockResolvedValueOnce(makeTextResponse('{"ok":true}'));

    const provider = new OpenAIProvider('gpt-4o');
    await provider.callStepWithTools('prompt', [oneTool()], executor, {});

    const msgs = mockCreate.mock.calls[1]![0].messages as Array<Record<string, unknown>>;
    const toolMsg = msgs.find((m) => m['role'] === 'tool') as Record<string, unknown>;
    expect(toolMsg['tool_call_id']).toBe(verbatimId);
  });

  // -----------------------------------------------------------------------
  // 7. Non-string MCP result → JSON.stringify applied
  // -----------------------------------------------------------------------
  it('non-string MCP result is JSON.stringified before appending as tool content', async () => {
    const objResult = { data: [1, 2, 3] };
    const executor = vi.fn().mockResolvedValue(objResult);
    mockCreate
      .mockResolvedValueOnce(makeToolCallResponse([{ id: 'c1', name: 'op' }]))
      .mockResolvedValueOnce(makeTextResponse('{"ok":true}'));

    const provider = new OpenAIProvider('gpt-4o');
    await provider.callStepWithTools('prompt', [oneTool()], executor, {});

    const msgs = mockCreate.mock.calls[1]![0].messages as Array<Record<string, unknown>>;
    const toolMsg = msgs.find((m) => m['role'] === 'tool') as Record<string, unknown>;
    expect(toolMsg['content']).toBe(JSON.stringify(objResult));
  });

  // -----------------------------------------------------------------------
  // 8. Sanitization — Bearer token in tool result is stripped
  // -----------------------------------------------------------------------
  it('sanitization: bearer token in tool result content is stripped before appending', async () => {
    const tokenResult = 'Fetched data. Bearer secrettoken123 is the auth.';
    const executor = vi.fn().mockResolvedValue(tokenResult);
    mockCreate
      .mockResolvedValueOnce(makeToolCallResponse([{ id: 'c1', name: 'op' }]))
      .mockResolvedValueOnce(makeTextResponse('{"ok":true}'));

    const provider = new OpenAIProvider('gpt-4o');
    await provider.callStepWithTools('prompt', [oneTool()], executor, {});

    const msgs = mockCreate.mock.calls[1]![0].messages as Array<Record<string, unknown>>;
    const toolMsg = msgs.find((m) => m['role'] === 'tool') as Record<string, unknown>;
    expect(String(toolMsg['content'])).not.toContain('secrettoken123');
    expect(String(toolMsg['content'])).toContain('[REDACTED]');
  });

  // -----------------------------------------------------------------------
  // 9. Error content: when sanitized error is empty → 'Error: (redacted)'
  // -----------------------------------------------------------------------
  it('when sanitized error string is empty, tool result content is "Error: (redacted)"', async () => {
    // An error with an empty message produces sanitizeError('') === '' → fallback fires.
    const failExecutor = vi.fn().mockRejectedValue(new Error(''));
    mockCreate
      .mockResolvedValueOnce(makeToolCallResponse([{ id: 'c1', name: 'op' }]))
      .mockResolvedValueOnce(makeTextResponse('{"ok":true}'));

    const provider = new OpenAIProvider('gpt-4o');
    await provider.callStepWithTools('prompt', [oneTool()], failExecutor, {});

    const msgs = mockCreate.mock.calls[1]![0].messages as Array<Record<string, unknown>>;
    const toolMsg = msgs.find((m) => m['role'] === 'tool') as Record<string, unknown>;
    expect(toolMsg['content']).toBe('Error: (redacted)');
  });

  // -----------------------------------------------------------------------
  // 10. Batch of N tool calls → N records + N tool messages
  // -----------------------------------------------------------------------
  it('batch of N tool calls: tool_call_count increments N times; N tool messages appended', async () => {
    const executor = vi.fn().mockResolvedValue('ok');
    mockCreate
      .mockResolvedValueOnce(
        makeToolCallResponse([
          { id: 'b1', name: 't1' },
          { id: 'b2', name: 't2' },
          { id: 'b3', name: 't3' },
        ]),
      )
      .mockResolvedValueOnce(makeTextResponse('{"done":true}'));

    const provider = new OpenAIProvider('gpt-4o');
    const result = await provider.callStepWithTools(
      'prompt',
      [oneTool('srv:t1'), oneTool('srv:t2'), oneTool('srv:t3')],
      executor,
      {},
    );

    expect(result.toolCalls).toHaveLength(3);
    const msgs = mockCreate.mock.calls[1]![0].messages as Array<Record<string, unknown>>;
    const toolMsgs = msgs.filter((m) => m['role'] === 'tool');
    expect(toolMsgs).toHaveLength(3);
  });

  // -----------------------------------------------------------------------
  // 11. Mid-batch budget exhaustion
  // -----------------------------------------------------------------------
  it('mid-batch budget exhaustion: first K execute, remaining get budget error, final extraction fires', async () => {
    const executor = vi.fn().mockResolvedValue('ok');
    mockCreate
      .mockResolvedValueOnce(
        makeToolCallResponse([
          { id: 'x1', name: 't1' },
          { id: 'x2', name: 't2' }, // budget exhausted here
          { id: 'x3', name: 't3' }, // budget exhausted here
        ]),
      )
      .mockResolvedValueOnce(makeTextResponse('{"final":true}'));

    const provider = new OpenAIProvider('gpt-4o');
    const result = await provider.callStepWithTools(
      'prompt',
      [oneTool('srv:t1'), oneTool('srv:t2'), oneTool('srv:t3')],
      executor,
      { maxToolCalls: 1 },
    );

    // Only x1 was actually executed
    expect(result.toolCalls).toHaveLength(1);
    expect(result.output).toEqual({ final: true });

    const msgs = mockCreate.mock.calls[1]![0].messages as Array<Record<string, unknown>>;
    const toolMsgs = msgs.filter((m) => m['role'] === 'tool');
    // All 3 must have tool responses (no orphaned tool_call_ids)
    expect(toolMsgs).toHaveLength(3);
    expect(toolMsgs[1]!['tool_call_id']).toBe('x2');
    expect(toolMsgs[1]!['content']).toBe('Error: tool call budget exhausted');
    expect(toolMsgs[2]!['tool_call_id']).toBe('x3');
    expect(toolMsgs[2]!['content']).toBe('Error: tool call budget exhausted');

    // Final extraction user message was appended
    const userMsgs = msgs.filter((m) => m['role'] === 'user') as Array<{ content: string }>;
    expect(userMsgs.at(-1)?.content).toContain('maximum number of tool calls');
  });

  // -----------------------------------------------------------------------
  // 12. inputSchema present → response_format is json_object (schema enforced via system prompt + validation loop)
  // -----------------------------------------------------------------------
  it('inputSchema present → response_format is json_object', async () => {
    const schema = {
      type: 'object',
      properties: { answer: { type: 'string' } },
      required: ['answer'],
    };
    mockCreate.mockResolvedValueOnce(makeTextResponse('{"answer":"yes"}'));

    const provider = new OpenAIProvider('gpt-4o');
    await provider.callStepWithTools('prompt', [], NOOP_EXECUTOR, { inputSchema: schema });

    expect(mockCreate.mock.calls[0]![0].response_format).toEqual({ type: 'json_object' });
  });

  // -----------------------------------------------------------------------
  // 13. compat endpoint (--base-url), inputSchema absent → response_format is NOT present
  // -----------------------------------------------------------------------
  it('compat endpoint (--base-url), inputSchema absent → response_format is NOT present', async () => {
    mockCreate.mockResolvedValueOnce(makeTextResponse('{"x":1}'));

    const provider = new OpenAIProvider('gpt-4o', 'https://compat.endpoint.com');
    await provider.callStepWithTools('prompt', [], NOOP_EXECUTOR, {});

    expect(mockCreate.mock.calls[0]![0]).not.toHaveProperty('response_format');
  });

  // -----------------------------------------------------------------------
  // 13b. native endpoint, inputSchema absent → response_format IS present
  // -----------------------------------------------------------------------
  it('native endpoint, inputSchema absent → response_format IS present', async () => {
    mockCreate.mockResolvedValueOnce(makeTextResponse('{"x":1}'));

    const provider = new OpenAIProvider('gpt-4o');
    await provider.callStepWithTools('prompt', [], NOOP_EXECUTOR, {});

    expect(mockCreate.mock.calls[0]![0].response_format).toEqual({ type: 'json_object' });
  });

  // -----------------------------------------------------------------------
  // 14. callStep still uses json_object (no regression)
  // -----------------------------------------------------------------------
  it('callStep still uses json_object response_format after the provider was modified', async () => {
    mockCreate.mockResolvedValueOnce(makeTextResponse('{"stable":true}'));

    const provider = new OpenAIProvider('gpt-4o');
    const result = await provider.callStep('verify callStep unchanged');

    expect(result).toEqual({ stable: true });
    expect(mockCreate.mock.calls[0]![0].response_format).toEqual({ type: 'json_object' });
    // callStepWithTools-style fields must NOT be present in callStep requests
    expect(mockCreate.mock.calls[0]![0]).not.toHaveProperty('tools');
  });

  // -----------------------------------------------------------------------
  // 15. max_fan_out: 1 — second start_run call triggers final extraction
  // -----------------------------------------------------------------------
  it('max_fan_out: 1 — second start_run call triggers final extraction', async () => {
    const executor = vi.fn().mockResolvedValue('ok');
    mockCreate
      .mockResolvedValueOnce(
        makeToolCallResponse([
          { id: 'c1', name: 'start_run' },
          { id: 'c2', name: 'start_run' },
        ]),
      )
      .mockResolvedValueOnce(makeTextResponse('{"done":true}'));

    const provider = new OpenAIProvider('gpt-4o');
    const result = await provider.callStepWithTools(
      'prompt',
      [oneTool('realm:start_run')],
      executor,
      { maxFanOut: 1 },
    );

    expect(result.output).toEqual({ done: true });
    // Only the first start_run should have been executed; second was budget-blocked
    expect(executor).toHaveBeenCalledTimes(1);
  });

  // -----------------------------------------------------------------------
  // 16. max_fan_out: undefined — start_run calls are not capped
  // -----------------------------------------------------------------------
  it('max_fan_out: undefined — start_run calls are not capped', async () => {
    const executor = vi.fn().mockResolvedValue('ok');
    mockCreate
      .mockResolvedValueOnce(
        makeToolCallResponse([
          { id: 'c1', name: 'start_run' },
          { id: 'c2', name: 'start_run' },
        ]),
      )
      .mockResolvedValueOnce(makeTextResponse('{"done":true}'));

    const provider = new OpenAIProvider('gpt-4o');
    const result = await provider.callStepWithTools(
      'prompt',
      [oneTool('realm:start_run')],
      executor,
      {},
    );

    expect(result.output).toEqual({ done: true });
    expect(executor).toHaveBeenCalledTimes(2);
  });
});

// =========================================================================
// issue #224 — in-conversation full-AJV correction (OpenAI-chat is IN SCOPE)
// =========================================================================
describe('OpenAIProvider.callStepWithTools — issue #224 in-conversation AJV correction', () => {
  beforeEach(() => {
    mockCreate.mockReset();
  });

  const strictSchema = {
    type: 'object',
    required: ['category'],
    properties: { category: { type: 'string', enum: ['billing', 'support'] } },
    additionalProperties: false,
  };

  // -----------------------------------------------------------------------
  // Primary (D4): right keys, WRONG TYPE — corrected in-conversation, tool results retained,
  // ZERO re-execution, settles without ever reaching a drive error branch.
  // -----------------------------------------------------------------------
  it('primary: right-keys-wrong-type output is corrected IN-CONVERSATION — tool executes exactly once, no re-execution', async () => {
    const executor = vi.fn().mockResolvedValue({ content: 'file data' });
    mockCreate
      .mockResolvedValueOnce(makeToolCallResponse([{ id: 'call_1', name: 'get_file' }]))
      // Right key, WRONG TYPE (number instead of the required string/enum).
      .mockResolvedValueOnce(makeTextResponse('{"category": 42}'))
      // Corrected — valid.
      .mockResolvedValueOnce(makeTextResponse('{"category": "billing"}'));

    const provider = new OpenAIProvider('gpt-4o');
    const result = await provider.callStepWithTools(
      'prompt',
      [oneTool('github:get_file')],
      executor,
      { validationOutputSchema: strictSchema },
    );

    expect(result.output).toEqual({ category: 'billing' });
    expect(executor).toHaveBeenCalledTimes(1);
    expect(result.toolCalls).toHaveLength(1);
    expect(result.correctionCount).toBe(1);
  });

  it("probe-equivalent control: a wrong-type output with NO validation*Schema configured is accepted as-is (today's pre-#224 behavior for a plugin that ignores the new fields)", async () => {
    const executor = vi.fn().mockResolvedValue('data');
    mockCreate
      .mockResolvedValueOnce(makeToolCallResponse([{ id: 'c1', name: 'op' }]))
      .mockResolvedValueOnce(makeTextResponse('{"category": 42}'));

    const provider = new OpenAIProvider('gpt-4o');
    const result = await provider.callStepWithTools('prompt', [oneTool()], executor, {});

    expect(result.output).toEqual({ category: 42 });
    expect(result.correctionCount).toBeUndefined();
  });

  // -----------------------------------------------------------------------
  // Leak pin (D5, AC-2): the correction message contains the whitelisted summary + enum
  // allowedValues, and NEVER the offending value.
  // -----------------------------------------------------------------------
  it('leak pin (AC-2): the correction message contains the enum allowedValues but NEVER the offending sentinel value', async () => {
    const executor = vi.fn().mockResolvedValue('data');
    mockCreate
      .mockResolvedValueOnce(makeToolCallResponse([{ id: 'c1', name: 'op' }]))
      .mockResolvedValueOnce(makeTextResponse('{"category": "OFFENDING_SENTINEL_XYZ"}'))
      .mockResolvedValueOnce(makeTextResponse('{"category": "billing"}'));

    const provider = new OpenAIProvider('gpt-4o');
    await provider.callStepWithTools('prompt', [oneTool()], executor, {
      validationOutputSchema: strictSchema,
    });

    // Third call's messages: [system, user:prompt, assistant:tool_calls, tool:result,
    // assistant:wrong-type-text, user:correction] — the FIRST string-content user message is the
    // original prompt, not the correction; take the LAST match.
    const thirdCallMsgs = mockCreate.mock.calls[2]![0].messages as Array<{
      role: string;
      content: unknown;
    }>;
    const stringUserMsgs = thirdCallMsgs.filter(
      (m) => m.role === 'user' && typeof m.content === 'string',
    );
    const text = String(stringUserMsgs.at(-1)?.content ?? '');
    expect(text).toContain('did not match the required JSON schema');
    expect(text).toContain('billing');
    expect(text).toContain('support');
    expect(text).not.toContain('OFFENDING_SENTINEL_XYZ');
  });

  // -----------------------------------------------------------------------
  // Observability (D6): one breadcrumb per correction; correctionCount reflects the total.
  // -----------------------------------------------------------------------
  it('observability (D6): emits one stderr breadcrumb per correction and surfaces correctionCount', async () => {
    const executor = vi.fn().mockResolvedValue('data');
    mockCreate
      .mockResolvedValueOnce(makeToolCallResponse([{ id: 'c1', name: 'op' }]))
      .mockResolvedValueOnce(makeTextResponse('{"category": 1}'))
      .mockResolvedValueOnce(makeTextResponse('{"category": 2}'))
      .mockResolvedValueOnce(makeTextResponse('{"category": "billing"}'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const provider = new OpenAIProvider('gpt-4o');
    const result = await provider.callStepWithTools('prompt', [oneTool()], executor, {
      validationOutputSchema: strictSchema,
    });

    expect(result.correctionCount).toBe(2);
    const breadcrumbs = errorSpy.mock.calls
      .map((c) => String(c[0]))
      .filter((s) => s.includes('output rejected (in-conversation)'));
    expect(breadcrumbs).toHaveLength(2);
    expect(breadcrumbs[0]).toContain('correcting (1)');
    expect(breadcrumbs[1]).toContain('correcting (2)');
    errorSpy.mockRestore();
  });

  // -----------------------------------------------------------------------
  // Both-schemas (D2): sequential AND, never allOf-combine.
  // -----------------------------------------------------------------------
  it('both-schemas (D2): valid under output_schema but INVALID under input_schema is rejected in-conversation (sequential AND)', async () => {
    const localOutputSchema = {
      type: 'object',
      required: ['category'],
      properties: { category: { type: 'string' } },
    };
    const localInputSchema = {
      type: 'object',
      required: ['category', 'confirmed'],
      properties: { category: { type: 'string' }, confirmed: { type: 'boolean' } },
    };
    const executor = vi.fn().mockResolvedValue('data');
    mockCreate
      .mockResolvedValueOnce(makeToolCallResponse([{ id: 'c1', name: 'op' }]))
      .mockResolvedValueOnce(makeTextResponse('{"category": "billing"}'))
      .mockResolvedValueOnce(makeTextResponse('{"category": "billing", "confirmed": true}'));

    const provider = new OpenAIProvider('gpt-4o');
    const result = await provider.callStepWithTools('prompt', [oneTool()], executor, {
      validationInputSchema: localInputSchema,
      validationOutputSchema: localOutputSchema,
    });

    expect(result.correctionCount).toBe(1);
    expect(result.output).toEqual({ category: 'billing', confirmed: true });
  });

  // -----------------------------------------------------------------------
  // _debug strip (D3): a _debug-bearing output that is valid-after-strip passes with ZERO
  // corrections.
  // -----------------------------------------------------------------------
  it('_debug strip (D3): a _debug-bearing output valid-after-strip passes with ZERO corrections', async () => {
    const executor = vi.fn().mockResolvedValue('data');
    mockCreate
      .mockResolvedValueOnce(makeToolCallResponse([{ id: 'c1', name: 'op' }]))
      .mockResolvedValueOnce(
        makeTextResponse('{"category": "billing", "_debug": "model reasoning trace"}'),
      );

    const provider = new OpenAIProvider('gpt-4o');
    const result = await provider.callStepWithTools('prompt', [oneTool()], executor, {
      validationOutputSchema: strictSchema,
    });

    expect(result.output).toEqual({ category: 'billing', _debug: 'model reasoning trace' });
    expect(result.correctionCount).toBeUndefined();
  });

  // -----------------------------------------------------------------------
  // Budget-exhaustion terminal (D4 §4) — pinned again here explicitly under the #224 describe
  // block (already covered by the rewritten test 3/3b above).
  // -----------------------------------------------------------------------
  it('budget-exhaustion terminal: a still schema-invalid final answer is RETURNED, never thrown', async () => {
    const executor = vi.fn().mockResolvedValue('data');
    mockCreate
      .mockResolvedValueOnce(makeToolCallResponse([{ id: 'c1', name: 'op' }]))
      .mockResolvedValueOnce(makeTextResponse('{"category": 999}'));

    const provider = new OpenAIProvider('gpt-4o');
    const result = await provider.callStepWithTools('prompt', [oneTool()], executor, {
      maxToolCalls: 1,
      validationOutputSchema: strictSchema,
    });

    expect(result.output).toEqual({ category: 999 });
  });

  // -----------------------------------------------------------------------
  // Contract (D7): every executor invocation — success, error, AND timeout — yields a toolCalls
  // entry (llm-provider.ts's shipped JSDoc clause, now enforced by a test).
  // -----------------------------------------------------------------------
  it('contract (D7): every executor invocation (success, error, timeout) yields a toolCalls entry', async () => {
    const hangingExecutor = vi
      .fn()
      .mockResolvedValueOnce('ok')
      .mockRejectedValueOnce(new Error('boom'))
      .mockReturnValueOnce(new Promise<unknown>(() => {}));
    mockCreate
      .mockResolvedValueOnce(
        makeToolCallResponse([
          { id: 't1', name: 'op' },
          { id: 't2', name: 'op' },
          { id: 't3', name: 'op' },
        ]),
      )
      .mockResolvedValueOnce(makeTextResponse('{"done":true}'));

    const provider = new OpenAIProvider('gpt-4o');
    const result = await provider.callStepWithTools('prompt', [oneTool()], hangingExecutor, {
      toolTimeoutMs: 1,
    });

    expect(result.toolCalls).toHaveLength(3);
    expect(result.toolCalls[0]?.error).toBeUndefined();
    expect(result.toolCalls[1]?.error).toBe('boom');
    expect(result.toolCalls[2]?.error).toBeDefined();
  });
});

// =========================================================================
// issue #224 — shared-budget characterization (named residual: corrections and tool calls draw
// on the SAME `tool_call_count`, incremented per tool call AND per correction, no reset/decrement)
// =========================================================================
describe('OpenAIProvider.callStepWithTools — issue #224 shared-budget characterization', () => {
  beforeEach(() => {
    mockCreate.mockReset();
  });

  const budgetSchema = {
    type: 'object',
    required: ['category'],
    properties: { category: { type: 'string', enum: ['billing', 'support'] } },
    additionalProperties: false,
  };

  it('corrections ALONE exhaust the shared maxToolCalls budget: 2 corrections, ZERO tool calls → performFinalExtraction, correctionCount===2', async () => {
    const executor = vi.fn().mockResolvedValue('data');
    mockCreate
      .mockResolvedValueOnce(makeTextResponse('{"category": 42}')) // correction #1 (count 0→1)
      .mockResolvedValueOnce(makeTextResponse('{"category": 43}')) // correction #2 (count 1→2 === maxCalls)
      .mockResolvedValueOnce(makeTextResponse('{"category": "billing"}')); // performFinalExtraction
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const provider = new OpenAIProvider('gpt-4o');
    const result = await provider.callStepWithTools('prompt', [oneTool()], executor, {
      maxToolCalls: 2,
      validationOutputSchema: budgetSchema,
    });

    expect(executor).not.toHaveBeenCalled();
    expect(result.toolCalls).toHaveLength(0);
    expect(result.correctionCount).toBe(2);
    expect(mockCreate).toHaveBeenCalledTimes(3);
    // The 3rd call is performFinalExtraction — it appends the over-budget prompt as the last user msg.
    const finalMsgs = mockCreate.mock.calls[2]![0].messages as Array<{
      role: string;
      content: string;
    }>;
    const finalUserMsgs = finalMsgs.filter((m) => m.role === 'user');
    expect(finalUserMsgs.at(-1)?.content).toContain('maximum number of tool calls');
    expect(result.output).toEqual({ category: 'billing' });

    const breadcrumbs = errorSpy.mock.calls
      .map((c) => String(c[0]))
      .filter((s) => s.includes('output rejected (in-conversation)'));
    expect(breadcrumbs).toHaveLength(2);
    errorSpy.mockRestore();
  });

  it('MIXED: 1 tool call + 1 correction exhausts a maxToolCalls:2 budget (both draw on ONE counter)', async () => {
    const executor = vi.fn().mockResolvedValue('file data');
    mockCreate
      .mockResolvedValueOnce(makeToolCallResponse([{ id: 'c1', name: 'op' }])) // tool call (count 0→1)
      .mockResolvedValueOnce(makeTextResponse('{"category": 42}')) // correction #1 (count 1→2 === maxCalls)
      .mockResolvedValueOnce(makeTextResponse('{"category": "billing"}')); // performFinalExtraction
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const provider = new OpenAIProvider('gpt-4o');
    const result = await provider.callStepWithTools('prompt', [oneTool()], executor, {
      maxToolCalls: 2,
      validationOutputSchema: budgetSchema,
    });

    expect(executor).toHaveBeenCalledTimes(1);
    expect(result.toolCalls).toHaveLength(1);
    expect(result.correctionCount).toBe(1);
    expect(mockCreate).toHaveBeenCalledTimes(3);
    const finalMsgs = mockCreate.mock.calls[2]![0].messages as Array<{
      role: string;
      content: string;
    }>;
    const finalUserMsgs = finalMsgs.filter((m) => m.role === 'user');
    expect(finalUserMsgs.at(-1)?.content).toContain('maximum number of tool calls');
    expect(result.output).toEqual({ category: 'billing' });

    const breadcrumbs = errorSpy.mock.calls
      .map((c) => String(c[0]))
      .filter((s) => s.includes('output rejected (in-conversation)'));
    expect(breadcrumbs).toHaveLength(1);
    errorSpy.mockRestore();
  });
});

// =========================================================================
// capabilities() tests
// =========================================================================
describe('OpenAIProvider.capabilities', () => {
  beforeEach(() => {
    mockCreate.mockReset();
  });

  // -----------------------------------------------------------------------
  // 15. jsonMode: true for native OpenAI (no baseUrl)
  // -----------------------------------------------------------------------
  it('capabilities() returns jsonMode: true for native OpenAI (no baseUrl)', () => {
    const provider = new OpenAIProvider('gpt-4o');
    // issue #313: a native endpoint carries NO strictGate — exact-match, so a gate leaking onto
    // the native path (which would silently disable strict everywhere) reds here.
    expect(provider.capabilities()).toEqual({
      jsonMode: true,
      providerId: 'openai',
      toolArgsStrict: true,
      // caching 3-B (D1, D3): OpenAI caches by its own rules; built without a base URL: default.
      promptCache: 'provider',
      endpoint: 'default',
    });
  });

  // -----------------------------------------------------------------------
  // 16. jsonMode: false when baseUrl is set
  // -----------------------------------------------------------------------
  it('capabilities() returns jsonMode: false when baseUrl is set', () => {
    const provider = new OpenAIProvider('gpt-4o', 'https://compat.example.com');
    // issue #313: the compat SHAPE pin — a compat endpoint declares the strictGate by default,
    // which is what makes strict default-off there.
    expect(provider.capabilities()).toEqual({
      jsonMode: false,
      providerId: 'openai',
      toolArgsStrict: true,
      strictGate: 'compat_endpoint',
      // caching 3-B (D1, D3): built with a base URL and no resolved endpoint: custom.
      promptCache: 'provider',
      endpoint: 'custom',
    });
  });

  // -----------------------------------------------------------------------
  // 17. callStep with baseUrl — response_format is NOT in request
  // -----------------------------------------------------------------------
  it('callStep with baseUrl — response_format is NOT in request', async () => {
    mockCreate.mockResolvedValueOnce(makeTextResponse('{"x":1}'));
    const provider = new OpenAIProvider('some-model', 'https://compat.example.com');
    await provider.callStep('prompt');
    expect(mockCreate.mock.calls[0]![0]).not.toHaveProperty('response_format');
  });

  // -----------------------------------------------------------------------
  // 18. callStepWithTools with baseUrl and inputSchema — response_format is NOT in request
  // -----------------------------------------------------------------------
  it('callStepWithTools with baseUrl and inputSchema — response_format is NOT in request', async () => {
    mockCreate.mockResolvedValueOnce(makeTextResponse('{"x":1}'));
    const provider = new OpenAIProvider('some-model', 'https://compat.example.com');
    await provider.callStepWithTools('prompt', [], NOOP_EXECUTOR, {
      inputSchema: { required: ['x'] },
    });
    expect(mockCreate.mock.calls[0]![0]).not.toHaveProperty('response_format');
  });
});

// =========================================================================
// issue #345 — Class-B tool failures (a call that RETURNS `isError: true`)
//
// MCP gives a tool two ways to fail. It can make the transport reject — Class A, an exception,
// which the catch branch has always recorded honestly. Or it can RETURN normally carrying
// `isError: true`: Class B, the polite failure the spec defines for a tool reporting its own
// error back to the model. Class B used to mint a SUCCESS-shaped record — no `error` field, the
// failure text buried in `result` — which made ToolCallRecord's own doc contract false and made
// every tool-reliability count read those failures as successes.
//
// The twin of this block lives in the OTHER provider's test file. Both mints are structural
// twins, so a cell on one proves nothing about the other.
// =========================================================================

/**
 * THE CAPTURED CLASS-B SHAPE — not hand-authored.
 *
 * Provenance: realm's OWN MCP server (dogfood, no external service), tool
 * `get_workflow_protocol`, arguments `{ workflow_id: 'no-such-workflow-345' }`, captured
 * 2026-08-21 over the real SDK stdio client against `packages/mcp-server/dist/server.js`. That is
 * realm's one genuine `isError` site (get-workflow-protocol.ts:62-68).
 *
 * REDACTION-INERT by construction: no `$HOME` path, no environment value, so it passes through
 * `sanitizeError` unchanged and the probe red-sets stay exact. Redaction has its own cell with a
 * purpose-built token fixture.
 *
 * A THIRD CLASS EXISTS AND IS NOT THIS ONE. Most realm MCP tools report failure as an in-band
 * SUCCESS-shaped envelope — `status: 'error'` inside the text, no `isError` key — which is realm's
 * designed agent-legible protocol, and incidentally the same invisibility shape this PR fixes one
 * level up. Nobody should "fix" that envelope into `isError` without a design decision.
 */
const CLASS_B_CAPTURED = {
  content: [{ type: 'text', text: 'Error: Workflow not found: no-such-workflow-345' }],
  isError: true,
};
const CLASS_B_TEXT = 'Error: Workflow not found: no-such-workflow-345';

describe('OpenAIProvider.callStepWithTools — Class-B tool failures (issue #345)', () => {
  beforeEach(() => {
    mockCreate.mockReset();
  });

  /** Runs one tool call whose executor resolves `value`, and returns its ToolCallRecord. */
  async function recordFor(value: unknown) {
    mockCreate
      .mockResolvedValueOnce(makeToolCallResponse([{ id: 'c1', name: 'op' }]))
      .mockResolvedValueOnce(makeTextResponse('{"result":"ok"}'));
    const result = await new OpenAIProvider('gpt-4o').callStepWithTools(
      'prompt',
      [oneTool()],
      vi.fn().mockResolvedValue(value),
      {},
    );
    return result.toolCalls[0]!;
  }

  it('a Class-B result is recorded as a FAILURE, carrying the tool own text', async () => {
    expect((await recordFor(CLASS_B_CAPTURED)).error).toBe(CLASS_B_TEXT);
  });

  it('`result` still carries the full serialized payload — evidence is never discarded', async () => {
    const record = await recordFor(CLASS_B_CAPTURED);
    expect(record.result).toBe(JSON.stringify(CLASS_B_CAPTURED));
    // The Class A / Class B distinction as an assertion: a call that RETURNED has a result; a
    // call that THREW does not.
    expect(record.result).not.toBeNull();
  });

  it('CONTROL — a plain success is untouched: no error, result verbatim', async () => {
    const ok = { content: [{ type: 'text', text: 'fine' }] };
    const record = await recordFor(ok);
    expect(record.error).toBeUndefined();
    expect(record.result).toBe(JSON.stringify(ok));
  });

  it('CONTROL — the CONVERSATION payload is byte-untouched by this fix', async () => {
    // What the MODEL sees is a conversation decision this fix has no business changing. The
    // natural drift is to route Class B through the catch branch's `'Error: ' + text` shape,
    // which would silently change what every agent reads mid-tool-loop.
    await recordFor(CLASS_B_CAPTURED);
    const followUp = JSON.stringify(mockCreate.mock.calls[1]![0]);
    // The serialized payload as it appears EMBEDDED in the request — JSON-escaped, since it is a
    // string inside a string. Asserted whole rather than by prefix: a partial match would pass on
    // a payload that had been rewritten after the first forty characters.
    const embedded = JSON.stringify(JSON.stringify(CLASS_B_CAPTURED)).slice(1, -1);
    expect(followUp).toContain(embedded);
    // And specifically NOT the catch branch's shape, which is where this would drift to.
    expect(followUp).not.toContain('Error: Error: Workflow not found');
  });

  it('MARKER — no text blocks at all', async () => {
    expect((await recordFor({ content: [], isError: true })).error).toBe(CLASS_B_NO_TEXT_MARKER);
  });

  it('MARKER — non-text blocks only', async () => {
    const record = await recordFor({
      content: [{ type: 'image', data: 'x', mimeType: 'image/png' }],
      isError: true,
    });
    expect(record.error).toBe(CLASS_B_NO_TEXT_MARKER);
  });

  it('MARKER — text blocks present but ALL EMPTY (the one that would render as unfailed)', async () => {
    // `text: ''` is transport-legal. An empty `error` would be falsy, so inspect's truthiness
    // check would hide it and a politely-failed call would render as a success — the exact defect,
    // reconstituted. The marker fires on the JOINED text being empty, not on blocks being absent.
    const record = await recordFor({
      content: [
        { type: 'text', text: '' },
        { type: 'text', text: '' },
      ],
      isError: true,
    });
    expect(record.error).toBe(CLASS_B_NO_TEXT_MARKER);
    expect(record.error!.length).toBeGreaterThan(0);
  });

  it('STRICT BOOLEAN — a non-boolean `isError` is recorded as a SUCCESS', async () => {
    // FIXTURE-ONLY: this wire state cannot occur. The SDK zod-validates every callTool response
    // (`CallToolResultSchema`, `isError: z.boolean().optional()`), so a non-boolean value fails
    // the parse, the promise rejects, and the call lands in the catch branch as Class A — recorded
    // WITH an error either way. The strict check therefore cannot swallow a real failure. This
    // pins the choice, not a reachable case; the premise breaks only if realm moves to
    // `CompatibilityCallToolResultSchema` or a transport that skips validation.
    const record = await recordFor({ ...CLASS_B_CAPTURED, isError: 'yes' });
    expect(record.error).toBeUndefined();
  });

  it('SANITIZE — Class-B text goes through the same redaction pass as a thrown error', async () => {
    // The two failure classes must not differ in what they leak.
    const record = await recordFor({
      content: [{ type: 'text', text: 'auth failed for Bearer sk-live-abcdef123456' }],
      isError: true,
    });
    expect(record.error).toBe('auth failed for Bearer [REDACTED]');
    expect(record.error).not.toContain('sk-live-abcdef123456');
  });
});

// =================================================================================================
// issue #600 PR 1a — D1 (OpenAI's mapper) + D1a (the shared private body) + D1b (the re-route)
// =================================================================================================
function makeTextResponseWithUsage(
  content: string,
  usage: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
  },
) {
  return {
    choices: [{ message: { role: 'assistant', content, tool_calls: undefined } }],
    usage,
  };
}

describe('OpenAIProvider — issue #600 PR 1a D1: prompt_tokens IS the total, never re-added', () => {
  beforeEach(() => {
    mockCreate.mockReset();
  });

  it('reads prompt_tokens VERBATIM as the whole prompt, and cached_tokens as a SUBSET — never summed onto it', async () => {
    mockCreate.mockResolvedValueOnce(
      makeTextResponseWithUsage('{"result":"ok"}', {
        prompt_tokens: 1200,
        completion_tokens: 40,
        prompt_tokens_details: { cached_tokens: 1150 },
      }),
    );
    const provider = new OpenAIProvider('gpt-4o');
    const result = await provider.callStepWithMeta('prompt');
    expect(result.usage).toHaveLength(1);
    const [entry] = result.usage!;
    // The mutant this cell exists to kill: `prompt_tokens + cached_tokens` would report 2350 —
    // double-counting the cache. OpenAI's own docs say `cached_tokens` is "present IN the prompt".
    expect(entry!.prompt_tokens).toBe(1200);
    expect(entry!.cache_read_input_tokens).toBe(1150);
    expect(entry!.uncached_input_tokens).toBe(50); // 1200 - 1150, the one derived field
    expect(entry!.output_tokens).toBe(40);
  });

  it('cache_write_tokens is read separately, never folded into prompt_tokens either', async () => {
    mockCreate.mockResolvedValueOnce(
      makeTextResponseWithUsage('{"result":"ok"}', {
        prompt_tokens: 500,
        completion_tokens: 10,
        prompt_tokens_details: { cache_write_tokens: 500 },
      }),
    );
    const result = await new OpenAIProvider('gpt-4o').callStepWithMeta('prompt');
    const [entry] = result.usage!;
    expect(entry!.prompt_tokens).toBe(500);
    expect(entry!.cache_write_tokens).toBe(500);
    expect(entry!.cache_read_input_tokens).toBeUndefined();
  });

  it('a response with NO usage block at all yields no usage entry field values — never a fabricated 0', async () => {
    mockCreate.mockResolvedValueOnce(makeTextResponse('{"result":"ok"}'));
    const result = await new OpenAIProvider('gpt-4o').callStepWithMeta('prompt');
    expect(result.usage).toHaveLength(1);
    expect(result.usage![0]!.prompt_tokens).toBeUndefined();
  });
});

describe('OpenAIProvider — issue #600 PR 1a D1a: usage travels through callStepWithMeta, never through callStep', () => {
  beforeEach(() => {
    mockCreate.mockReset();
  });

  it('callStep (public, untouched signature) DISCARDS usage by construction', async () => {
    mockCreate.mockResolvedValueOnce(
      makeTextResponseWithUsage('{"result":"ok"}', { prompt_tokens: 1200, completion_tokens: 40 }),
    );
    const result = await new OpenAIProvider('gpt-4o').callStep('prompt');
    // callStep's return type is Record<string, unknown> — the parsed object only, no usage field
    // to even discard from; this is the type-level guarantee constraint 2 requires.
    expect(result).toEqual({ result: 'ok' });
    expect(Object.keys(result)).not.toContain('usage');
  });

  it('BYTE-IDENTITY — the request body callStep sends is IDENTICAL to what callStepWithMeta sends for the same bare arm (constraint 1)', async () => {
    mockCreate.mockResolvedValueOnce(makeTextResponse('{"a":1}'));
    await new OpenAIProvider('gpt-4o').callStep('same prompt', undefined, 'profile text');
    const viaCallStep = JSON.stringify(mockCreate.mock.calls[0]![0]);

    mockCreate.mockReset();
    mockCreate.mockResolvedValueOnce(makeTextResponse('{"a":1}'));
    await new OpenAIProvider('gpt-4o').callStepWithMeta('same prompt', undefined, 'profile text');
    const viaCallStepWithMeta = JSON.stringify(mockCreate.mock.calls[0]![0]);

    expect(viaCallStepWithMeta).toBe(viaCallStep);
  });

  it('two billed requests (the non-JSON retry) yield TWO usage entries, in wire order — count-agnostic', async () => {
    mockCreate
      .mockResolvedValueOnce(
        makeTextResponseWithUsage('not JSON', { prompt_tokens: 900, completion_tokens: 12 }),
      )
      .mockResolvedValueOnce(
        makeTextResponseWithUsage('{"result":"ok"}', { prompt_tokens: 950, completion_tokens: 8 }),
      );
    const result = await new OpenAIProvider('gpt-4o').callStepWithMeta('prompt');
    expect(result.usage).toHaveLength(2);
    expect(result.usage![0]!.request_index).toBe(0);
    expect(result.usage![0]!.prompt_tokens).toBe(900);
    expect(result.usage![1]!.request_index).toBe(1);
    expect(result.usage![1]!.prompt_tokens).toBe(950);
  });
});

describe('OpenAIProvider — issue #600 PR 1a (D9): every entry point carries what was billed', () => {
  // A per-member sweep found SIX of the seven `attachBilledUsage` call sites unpinned: commenting
  // any one of them out left the whole cli suite green. This is the patch's headline deliverable —
  // "one catch at the entry point sees everything billed, whatever threw below" — so each entry
  // point needs its own cell, on each provider.
  beforeEach(() => {
    mockCreate.mockReset();
  });

  const billThenThrow = (): void => {
    mockCreate
      .mockResolvedValueOnce(
        makeTextResponseWithUsage('not JSON', {
          prompt_tokens: 900,
          completion_tokens: 11,
          prompt_tokens_details: { cached_tokens: 400 },
        }),
      )
      .mockImplementation(async () => {
        throw new Error('500 upstream exploded');
      });
  };
  const billedOn = async (call: () => Promise<unknown>): Promise<unknown> => {
    try {
      await call();
      expect.unreachable('the call must throw');
    } catch (err) {
      return (err as { driveCall?: { usage?: unknown[] } }).driveCall?.usage;
    }
  };

  it('callStep — the public single-shot path', async () => {
    billThenThrow();
    const usage = await billedOn(() => new OpenAIProvider('gpt-4o').callStep('prompt'));
    expect(usage).toHaveLength(1);
    expect((usage as Array<{ prompt_tokens?: number }>)[0]).toMatchObject({ prompt_tokens: 900 });
  });

  it('callStepWithMeta, NON-strict — the re-routed path every step now takes', async () => {
    billThenThrow();
    const usage = await billedOn(() => new OpenAIProvider('gpt-4o').callStepWithMeta('prompt'));
    expect(usage).toHaveLength(1);
    expect((usage as Array<{ prompt_tokens?: number }>)[0]).toMatchObject({ prompt_tokens: 900 });
  });

  it('callStepWithMeta, NON-strict, CLOCKED — the shape of every real drive keeps the usage', async () => {
    // The cells here run clockless, which skips driveCreate — the wrapper every real drive goes
    // through, and which attaches its own payload before this entry point's catch ever runs.
    billThenThrow();
    const usage = await billedOn(() =>
      new OpenAIProvider('gpt-4o').callStepWithMeta('prompt', undefined, undefined, {
        llmClock: { ceilingMs: 60_000 },
      }),
    );
    expect(usage).toHaveLength(1);
    expect((usage as Array<{ prompt_tokens?: number }>)[0]).toMatchObject({ prompt_tokens: 900 });
  });

  it('callStepWithMeta, STRICT — the ladder catch, the seventh site and the one a name-based sweep misses', async () => {
    // This site passes a differently-named accumulator, which is how a grep for the other six
    // missed it entirely.
    billThenThrow();
    const usage = await billedOn(() =>
      new OpenAIProvider('gpt-4o').callStepWithMeta(
        'prompt',
        { type: 'object', properties: {}, additionalProperties: false },
        undefined,
        { structuredOutputStrict: true },
      ),
    );
    expect(usage).toBeDefined();
    expect((usage as unknown[]).length).toBeGreaterThanOrEqual(1);
  });
});

// =================================================================================================
// GHSA-gxfq cell 17: model text is hidden BEFORE it is cut to 200 characters. A FAKE secret starts
// 5 characters before the cut; cut first, its first 5 characters reach the thrown message, where no
// pass can recognise them. Each case asserts the message is the site's own (a witness), that the
// oracle finds no form of the secret, and that no 4-character prefix of it is left.
// =================================================================================================
describe('cut after hiding (GHSA-gxfq cell 17)', () => {
  /** A FAKE secret written here: a `"`, a `\` and a newline. */
  const SECRET = 'fk"1\\2\n3z';
  /** Model text whose secret starts 5 characters before the 200-character cut. */
  const STRADDLING = `${'x'.repeat(195)}${SECRET} tail`;

  beforeEach(() => {
    mockCreate.mockReset();
    setAdditionalRedactionValues([SECRET]);
  });
  afterEach(() => {
    setAdditionalRedactionValues([]);
  });

  /**
   * (b) What a failing case prints: whether the message is the site's own, the oracle's
   * `{ path, decoders }` pairs, and whether a 4-character prefix of the secret is left — never the
   * message or the secret.
   */
  const facts = (err: unknown, site: string) => {
    const message = err instanceof Error ? err.message : String(err);
    return {
      site: message.includes(site),
      found: leakedForms(message, SECRET),
      prefixLeft: message.includes(SECRET.slice(0, 4)),
    };
  };
  const HIDDEN = { site: true, found: [], prefixLeft: false };

  const STRICT_SCHEMA = { type: 'object', properties: {}, additionalProperties: false };

  it('openai-provider.ts — non-JSON content after retry', async () => {
    mockCreate
      .mockResolvedValueOnce(makeTextResponse('not JSON'))
      .mockResolvedValueOnce(makeTextResponse(STRADDLING));
    const err = await new OpenAIProvider('gpt-4o').callStep('prompt').catch((e: unknown) => e);
    // (a) red when this site cuts the model text before hiding it.
    expect(facts(err, 'OpenAI returned non-JSON content after retry: ')).toEqual(HIDDEN);
  });

  it('openai-provider.ts — a refusal under strict decoding', async () => {
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { role: 'assistant', content: null, refusal: STRADDLING } }],
    });
    const err = await new OpenAIProvider('gpt-4o')
      .callStepWithMeta('prompt', STRICT_SCHEMA, undefined, { structuredOutputStrict: true })
      .catch((e: unknown) => e);
    // (a) red when this site cuts the refusal before hiding it.
    expect(facts(err, "OpenAI's model refused the request (refusal): ")).toEqual(HIDDEN);
  });

  it('openai-provider.ts — non-JSON content under strict decoding', async () => {
    mockCreate.mockResolvedValueOnce(makeTextResponse(STRADDLING));
    const err = await new OpenAIProvider('gpt-4o')
      .callStepWithMeta('prompt', STRICT_SCHEMA, undefined, { structuredOutputStrict: true })
      .catch((e: unknown) => e);
    // (a) red when this site cuts the model text before hiding it.
    expect(facts(err, 'OpenAI returned non-JSON content under strict decoding: ')).toEqual(HIDDEN);
  });
});

// =========================================================================
// issue #600 PR 2 — what each OpenAI request records (B3, B4). Realm sends OpenAI no cache field.
// On a failing CI host each cell prints the recorded request facts: field values, never an
// environment, header or key.
// =========================================================================
describe('OpenAIProvider — the request facts (issue #600 PR 2)', () => {
  const SCHEMA = {
    type: 'object',
    additionalProperties: false,
    required: ['x'],
    properties: { x: { type: 'string' } },
  };
  const facts = (usage: ReadonlyArray<Record<string, unknown>> | undefined) => {
    const { request_index: _i, request_start: _s, prompt_tokens: _p, ...rest } = usage![0]!;
    return rest;
  };
  // Caching 3-M (A-0): these requests have no head (no `cachePrefixChars`), and each records the
  // parts of what it sent. Every digest is taken here from the body the SDK received as call `n`:
  // its system message, the prompt, and its response format.
  const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
  const sentParts = (n: number): Record<string, unknown> => {
    const body = mockCreate.mock.calls[n]![0] as {
      messages: Array<{ content: string }>;
      response_format: unknown;
    };
    return {
      prefix_parts: {
        system: sha256(body.messages[0]!.content),
        prompt: sha256('prompt'),
        format: sha256(JSON.stringify(body.response_format)),
      },
    };
  };

  beforeEach(() => {
    mockCreate.mockReset();
  });

  // G7 (OpenAI), both record sites: the JSON-mode path and the strict path. (a) red when OpenAI
  // does not write provider_rules, or writes cache_split_offered true; 3-M A-0: also red when an
  // unsplit request records no parts, a digest of anything but what it sent, or the wrong strict;
  // (b) prints the facts.
  it('G7 — provider_rules and cache_split_offered false, on both record sites; no lifetime fields', async () => {
    mockCreate.mockResolvedValueOnce(makeTextResponse('{"x":"a"}'));
    const plain = await new OpenAIProvider('gpt-4o').callStepWithMeta('prompt', SCHEMA);
    expect(facts(plain.usage as never)).toEqual({
      cache_requested: 'provider_rules',
      cache_split_offered: false,
      ...sentParts(0),
      request_strict_sent: false,
    });
    mockCreate.mockResolvedValueOnce(makeTextResponse('{"x":"a"}'));
    const strict = await new OpenAIProvider('gpt-4o').callStepWithMeta(
      'prompt',
      SCHEMA,
      undefined,
      {
        structuredOutputStrict: true,
      },
    );
    expect(facts(strict.usage as never)).toEqual({
      cache_requested: 'provider_rules',
      cache_split_offered: false,
      ...sentParts(1),
      request_strict_sent: true,
    });
    // Realm sends OpenAI no cache field.
    for (const call of mockCreate.mock.calls) {
      expect(JSON.stringify(call[0])).not.toContain('cache');
    }
  });

  // G8 (OpenAI). (a) red when `model` is read from the requested model; (b) prints the model.
  it("G8 — model is the response's own (a dated id), never the requested one; none without one", async () => {
    mockCreate.mockResolvedValueOnce({
      ...makeTextResponse('{"x":"a"}'),
      model: 'gpt-4o-2026-01-01',
    });
    const answered = await new OpenAIProvider('gpt-4o').callStepWithMeta('prompt', SCHEMA);
    expect(answered.usage![0]!.model).toBe('gpt-4o-2026-01-01');
    mockCreate.mockResolvedValueOnce(makeTextResponse('{"x":"a"}'));
    const unnamed = await new OpenAIProvider('gpt-4o').callStepWithMeta('prompt', SCHEMA);
    expect(unnamed.usage![0]).not.toHaveProperty('model');
  });

  // G10 (OpenAI, the SDK mocked). The real SDK's --base-url and environment-variable routes are
  // `endpoint-600.test.ts`'s. (a) red when endpoint is always 'default'; (b) prints the endpoint.
  it("G10 — endpoint: 'default' at the SDK's own address, 'custom' elsewhere, absent without baseURL", async () => {
    const withBase = (baseURL: string) =>
      vi.mocked(OpenAI).mockImplementationOnce(function () {
        return { chat: { completions: { create: mockCreate } }, baseURL };
      } as never);
    withBase(OPENAI_DEFAULT_BASE_URL);
    mockCreate.mockResolvedValueOnce(makeTextResponse('{"x":"a"}'));
    const native = await new OpenAIProvider('gpt-4o').callStepWithMeta('prompt', SCHEMA);
    expect(native.usage![0]!.endpoint).toBe('default');
    withBase('https://compat.example/v1');
    mockCreate.mockResolvedValueOnce(makeTextResponse('{"x":"a"}'));
    const compat = await new OpenAIProvider('gpt-4o').callStepWithMeta('prompt', SCHEMA);
    expect(compat.usage![0]!.endpoint).toBe('custom');
    expect(JSON.stringify(compat.usage)).not.toContain('compat.example');
    mockCreate.mockResolvedValueOnce(makeTextResponse('{"x":"a"}'));
    const mocked = await new OpenAIProvider('gpt-4o').callStepWithMeta('prompt', SCHEMA);
    expect(mocked.usage![0]).not.toHaveProperty('endpoint');
  });
});
