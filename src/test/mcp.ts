import type { FetchLike } from '../../packages/llm-providers/src/providers';
import { MCP_PROTOCOL_VERSION } from '../../packages/llm-providers/src/tools';

/** Test helpers: a tool server (MCP over Streamable HTTP) that answers from a handler. */
export interface Seen {
  url: string;
  init: RequestInit;
  body: Record<string, unknown>;
}

export type Handler = (body: Record<string, unknown>) => Response | Promise<Response>;

/** A tool server: answers `initialize` with a session, `notifications/initialized` with 202, and the rest with `handle`. */
export function mcpServer(handle: Handler, { session = 'sess-1', version = MCP_PROTOCOL_VERSION }: { session?: string | null; version?: string } = {}): { fetch: FetchLike; seen: Seen[] } {
  const seen: Seen[] = [];
  return {
    seen,
    fetch: async (url, init) => {
      const body = JSON.parse(init.body as string) as Record<string, unknown>;
      seen.push({ url, init, body });
      if (body.method === 'initialize') {
        return jsonRpc(body.id, { protocolVersion: version, capabilities: { tools: {} }, serverInfo: { name: 'transit', version: '1' } }, session ? { 'Mcp-Session-Id': session } : {});
      }
      if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
      return handle(body);
    },
  };
}

export function jsonRpc(id: unknown, result: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), { status: 200, headers: { 'Content-Type': 'application/json', ...headers } });
}

