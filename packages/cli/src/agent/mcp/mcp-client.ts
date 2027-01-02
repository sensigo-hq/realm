// mcp-client.ts — Manages stdio MCP server subprocess lifecycles.
// This is the only file in the codebase that imports @modelcontextprotocol/sdk directly.
import { Client } from '@modelcontextprotocol/sdk/client';
import {
  DEFAULT_INHERITED_ENV_VARS,
  StdioClientTransport,
} from '@modelcontextprotocol/sdk/client/stdio.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import type { Stream } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { WorkflowError } from '@sensigo/realm';
import { startEnvironment } from '../../lib/settings-file.js';
import type { McpClient as IMcpClient, McpServerConfig, McpTool } from './mcp-extensions.js';

/**
 * F6 (#729 PR-3 correction 1): a tool server's stderr, forwarded line by line through
 * `process.stderr.write` — which the writer wraps — so each line is masked at the stream's audience
 * (a log under `realm agent --log-mode` and `realm listen`), never written straight to fd 2. Whole
 * lines only, so a value is never split across two passes; a last line with no newline is written
 * when the stream ends.
 */
export function forwardLines(stream: Stream | null): void {
  if (stream === null) return;
  const decoder = new StringDecoder('utf8');
  let pending = '';
  stream.on('data', (chunk: Buffer | string) => {
    pending += typeof chunk === 'string' ? chunk : decoder.write(chunk);
    let end = pending.indexOf('\n');
    while (end >= 0) {
      process.stderr.write(pending.slice(0, end + 1));
      pending = pending.slice(end + 1);
      end = pending.indexOf('\n');
    }
  });
  stream.on('end', () => {
    pending += decoder.end();
    if (pending !== '') process.stderr.write(`${pending}\n`);
    pending = '';
  });
}

/** How much longer the SDK waits for a tool than its caller, which gives up on its own clock. */
const LATE_ANSWER_MS = 30_000;

/**
 * What an error from {@link McpClient.call} says of the tool: `answered`, its server sent the error;
 * `broke_off`, the connection closed or time ran out during the call, so the tool may still have run.
 * `undefined`: not an error of the protocol. A server may use the two codes of `broke_off` itself; its
 * answer then reads as none, the careful side.
 */
export function toolCallEnd(err: unknown): 'answered' | 'broke_off' | undefined {
  if (!(err instanceof McpError)) return undefined;
  return err.code === ErrorCode.ConnectionClosed || err.code === ErrorCode.RequestTimeout
    ? 'broke_off'
    : 'answered';
}

export class McpClient implements IMcpClient {
  private readonly _servers: Map<string, McpServerConfig>;
  private readonly _clients: Map<string, Client> = new Map();

  constructor(servers: McpServerConfig[], signal?: AbortSignal) {
    this._servers = new Map(servers.map((s) => [s.id, s]));
    if (signal) {
      // Register unconditionally — a signal that fires before first connect must still trigger cleanup.
      signal.addEventListener(
        'abort',
        () => {
          void this.disconnect();
        },
        { once: true },
      );
    }
  }

  /**
   * Creates and connects an SDK Client for the given config.
   * Override in tests to inject an in-process transport and avoid spawning real subprocesses.
   */
  protected async _createClient(
    config: McpServerConfig,
    expandedEnv: Record<string, string>,
  ): Promise<Client> {
    // The SDK gives every server a few names of this program's environment: those it was started with.
    const env = startEnvironment();
    const few = DEFAULT_INHERITED_ENV_VARS.flatMap((name) => {
      const value = env[name];
      // One that isn't there is said too: it would be taken from this program's environment.
      return value === process.env[name] ? [] : [[name, value as string] as const];
    });
    const given = { ...Object.fromEntries(few), ...expandedEnv };
    const params: {
      command: string;
      args?: string[];
      env?: Record<string, string>;
      stderr: 'pipe';
    } = {
      command: config.command ?? '',
      ...(config.args !== undefined ? { args: config.args } : {}),
      ...(Object.keys(given).length > 0 ? { env: given } : {}),
      // F6 (#729 PR-3 correction 1): never the inherited fd 2 — see forwardLines.
      stderr: 'pipe',
    };
    const transport = new StdioClientTransport(params);
    forwardLines(transport.stderr);
    const client = new Client({ name: 'realm-agent', version: '0.1.0' });
    try {
      await client.connect(transport);
    } catch (e) {
      throw new WorkflowError(`MCP server '${config.id}': connection failed: ${String(e)}`, {
        code: 'MCP_CONNECTION_FAILED',
        category: 'ENGINE',
        agentAction: 'stop',
        retryable: false,
      });
    }
    return client;
  }

  async connect(serverId: string): Promise<void> {
    if (this._clients.has(serverId)) return;
    const config = this._servers.get(serverId);
    if (!config) {
      throw new WorkflowError(`MCP server '${serverId}' is not configured`, {
        code: 'MCP_CONNECTION_FAILED',
        category: 'ENGINE',
        agentAction: 'stop',
        retryable: false,
      });
    }
    const expandedEnv = this._expandEnv(serverId, config);
    const client = await this._createClient(config, expandedEnv);
    // Idempotency check after await — guards against concurrent connect() calls.
    if (!this._clients.has(serverId)) {
      this._clients.set(serverId, client);
    } else {
      void client.close();
    }
  }

  async getTools(serverId: string, allowList: string[]): Promise<McpTool[]> {
    await this.connect(serverId);
    const client = this._clients.get(serverId)!;
    const result = await client.listTools();
    const tools: McpTool[] = result.tools.map((t) => ({
      name: t.name,
      description: t.description ?? '',
      inputSchema: t.inputSchema as Record<string, unknown>,
    }));
    if (allowList.length === 0) return tools;
    return tools.filter((t) => allowList.includes(t.name));
  }

  async call(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
    toolTimeoutMs: number,
  ): Promise<unknown> {
    await this.connect(serverId);
    const client = this._clients.get(serverId)!;
    // Without a limit the SDK gives up after 60 seconds, whatever the step allows.
    return client.callTool({ name: toolName, arguments: args }, undefined, {
      timeout: toolTimeoutMs + LATE_ANSWER_MS,
    });
  }

  async disconnect(): Promise<void> {
    const clients = [...this._clients.values()];
    this._clients.clear();
    await Promise.allSettled(clients.map((c) => c.close()));
  }

  private _expandEnv(serverId: string, config: McpServerConfig): Record<string, string> {
    const expanded: Record<string, string> = {};
    for (const [key, value] of Object.entries(config.env ?? {})) {
      const result = value.replace(/\$\{([^}]+)\}/g, (_match, varName: string): string => {
        const v = process.env[varName];
        if (v === undefined) {
          throw new WorkflowError(`MCP server '${serverId}': env var ${varName} is not set`, {
            code: 'MCP_CONNECTION_FAILED',
            category: 'ENGINE',
            agentAction: 'stop',
            retryable: false,
          });
        }
        return v;
      });
      expanded[key] = result;
    }
    return expanded;
  }
}
