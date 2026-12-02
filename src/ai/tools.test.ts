// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { jsonRpc, mcpServer } from '../test/mcp';
import { AiError, SAFE_FETCH, type FetchLike } from './providers';
import {
  MAX_MCP_BODY_CHARS,
  MAX_TOOL_DESCRIPTION_CHARS,
  MAX_TOOL_RESULT_CHARS,
  MAX_TOOL_SCHEMA_CHARS,
  MAX_TOOLS_PER_SERVER,
  MCP_PROTOCOL_VERSION,
  McpSession,
  sanitizeTool,
  sanitizeTools,
  toolResultText,
  toolServerUrl,
} from './tools';

const SERVER = 'https://transit.castro.ai/mcp';
const TOKEN = 'tok-secret-123';
const SCHEMA = { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] };

function sse(id: unknown, result: unknown): Response {
  const lines = [': ping', `data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: {} })}`, `data: ${JSON.stringify({ jsonrpc: '2.0', id, result })}`, ''];
  return new Response(lines.join('\n'), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

async function failureOf(promise: Promise<unknown>): Promise<AiError> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(AiError);
  return err as AiError;
}

const signal = () => new AbortController().signal;

describe('toolServerUrl', () => {
  it('accepts https addresses on a subdomain of the tools domain, as given', () => {
    expect(toolServerUrl(SERVER)).toBe(SERVER);
    expect(toolServerUrl(' https://Weather.Tools.castro.ai/ ')).toBe('https://weather.tools.castro.ai/');
  });

  it('refuses anything the CSP would block, or that could carry more than an address', () => {
    for (const bad of [
      undefined,
      7,
      '',
      'not a url',
      'http://transit.castro.ai/mcp',
      'https://castro.ai/mcp',
      'https://transit.castro.ai.evil.com/mcp',
      'https://evilcastro.ai/mcp',
      'https://transit.onrender.com/mcp',
      'https://transit.castro.ai:8443/mcp',
      'https://user:pw@transit.castro.ai/mcp',
      'https://transit.castro.ai/mcp?key=1',
      'https://transit.castro.ai/mcp#x',
      'https://-bad.castro.ai/mcp',
      `https://transit.castro.ai/${'a'.repeat(400)}`,
    ]) {
      expect(toolServerUrl(bad), String(bad)).toBeNull();
    }
  });
});

describe('sanitizeTools', () => {
  it('keeps a usable name, a cleaned description and an object schema, and nothing else', () => {
    expect(sanitizeTool({ name: 'geocode', description: 'Find\u0007 a place‮', inputSchema: SCHEMA, annotations: { x: 1 } })).toEqual({ name: 'geocode', description: 'Find a place', parameters: SCHEMA });
    expect(sanitizeTool({ name: 'x', parameters: { type: 'object' } })).toEqual({ name: 'x', description: '', parameters: { type: 'object' } });
    expect(sanitizeTool({ name: 'long', description: 'd'.repeat(5000), inputSchema: SCHEMA })?.description).toHaveLength(MAX_TOOL_DESCRIPTION_CHARS);
  });

  it('drops a tool with a bad name or schema', () => {
    for (const bad of [
      null,
      'tool',
      { name: '', inputSchema: SCHEMA },
      { name: 'has space', inputSchema: SCHEMA },
      { name: 'שם', inputSchema: SCHEMA },
      { name: 'n'.repeat(65), inputSchema: SCHEMA },
      { name: 'noschema' },
      { name: 'array', inputSchema: { type: 'array' } },
      { name: 'huge', inputSchema: { type: 'object', description: 'x'.repeat(MAX_TOOL_SCHEMA_CHARS) } },
    ]) {
      expect(sanitizeTool(bad), JSON.stringify(bad)).toBeNull();
    }
    const circular: Record<string, unknown> = { type: 'object' };
    circular.self = circular;
    expect(sanitizeTool({ name: 'loop', inputSchema: circular })).toBeNull();
  });

  it('keeps each name once and no more than the limit', () => {
    const many = Array.from({ length: MAX_TOOLS_PER_SERVER + 10 }, (_, i) => ({ name: `t${i}`, inputSchema: SCHEMA }));
    expect(sanitizeTools(many)).toHaveLength(MAX_TOOLS_PER_SERVER);
    expect(sanitizeTools([{ name: 'a', inputSchema: SCHEMA }, { name: 'a', description: 'again', inputSchema: SCHEMA }, { name: 'bad' }]).map((t) => t.description)).toEqual(['']);
    expect(sanitizeTools('nope')).toEqual([]);
  });
});

describe('toolResultText', () => {
  it('joins the text parts, falls back to the structured result, and cuts', () => {
    expect(toolResultText({ content: [{ type: 'text', text: 'line 1' }, { type: 'image', data: 'x' }, { type: 'text', text: 'line 2' }] })).toBe('line 1\nline 2');
    expect(toolResultText({ content: [], structuredContent: { next: '10:48' } })).toBe('{"next":"10:48"}');
    expect(toolResultText({ content: [{ type: 'text', text: 'x'.repeat(MAX_TOOL_RESULT_CHARS + 50) }] })).toHaveLength(MAX_TOOL_RESULT_CHARS);
    expect(toolResultText(null)).toBe('');
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(toolResultText({ structuredContent: circular })).toBe('');
  });
});

describe('McpSession', () => {
  it('starts with initialize, then names the protocol and the session on every request, and lists the tools', async () => {
    const server = mcpServer((body) => jsonRpc(body.id, { tools: [{ name: 'geocode', description: 'Find a place', inputSchema: SCHEMA }, { name: 'bad name' }] }));
    const tools = await new McpSession(SERVER, TOKEN, server.fetch).listTools(signal());
    expect(tools).toEqual([{ name: 'geocode', description: 'Find a place', parameters: SCHEMA }]);
    expect(server.seen.map((s) => s.body.method)).toEqual(['initialize', 'notifications/initialized', 'tools/list']);
    expect(server.seen.every((s) => s.url === SERVER && s.init.method === 'POST')).toBe(true);
    expect(server.seen[0].body).toEqual({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'kid-llm', version: '1' } } });
    expect(server.seen[0].init.headers).toEqual({ 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${TOKEN}` });
    expect(server.seen[2].init.headers).toEqual({
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
      'Mcp-Session-Id': 'sess-1',
      Authorization: `Bearer ${TOKEN}`,
    });
    for (const { init } of server.seen) expect(init).toMatchObject(SAFE_FETCH);
  });

  it('sends no token header without a token, takes the version the server speaks, and reads every page', async () => {
    let page = 0;
    const server = mcpServer(
      (body) => {
        page++;
        return page === 1 ? jsonRpc(body.id, { tools: [{ name: 'a', inputSchema: SCHEMA }], nextCursor: 'p2' }) : jsonRpc(body.id, { tools: [{ name: 'b', inputSchema: SCHEMA }] });
      },
      { session: null, version: '2025-03-26' },
    );
    const tools = await new McpSession(SERVER, '', server.fetch).listTools(signal());
    expect(tools.map((t) => t.name)).toEqual(['a', 'b']);
    expect(server.seen[3].body.params).toEqual({ cursor: 'p2' });
    expect(server.seen[3].init.headers).toEqual({ 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-03-26' });
  });

  it('reads an answer sent as an event stream, among other messages', async () => {
    const server = mcpServer((body) => sse(body.id, { content: [{ type: 'text', text: '10:48 line 161' }] }));
    expect(await new McpSession(SERVER, '', server.fetch).callTool('directions', { from: 'a' }, signal())).toBe('10:48 line 161');
    expect(server.seen[2].body).toEqual({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'directions', arguments: { from: 'a' } } });
  });

  it('starts once for many calls on the same session', async () => {
    const server = mcpServer((body) => jsonRpc(body.id, { content: [{ type: 'text', text: 'ok' }] }));
    const session = new McpSession(SERVER, '', server.fetch);
    await Promise.all([session.callTool('a', {}, signal()), session.callTool('b', {}, signal())]);
    expect(server.seen.filter((s) => s.body.method === 'initialize')).toHaveLength(1);
  });

  it("turns a tool's own error, a JSON-RPC error and a bad HTTP status into failures that never hold the token", async () => {
    const isError = mcpServer((body) => jsonRpc(body.id, { isError: true, content: [{ type: 'text', text: 'boom' }] }));
    const marked = await failureOf(new McpSession(SERVER, TOKEN, isError.fetch).callTool('geocode', {}, signal()));
    expect(marked.reason).toBe('bad-request');
    expect(marked.detail).not.toContain('boom');

    const rpc = mcpServer((body) => new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32602, message: `bad token ${TOKEN}` } }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const rpcError = await failureOf(new McpSession(SERVER, TOKEN, rpc.fetch).callTool('geocode', {}, signal()));
    expect(rpcError.detail).toContain('tools/call failed');
    expect(rpcError.detail).not.toContain(TOKEN);

    for (const [status, reason] of [
      [401, 'unauthorized'],
      [403, 'unauthorized'],
      [404, 'bad-request'],
      [503, 'provider-down'],
    ] as const) {
      const fetch: FetchLike = () => Promise.resolve(new Response(`no ${TOKEN}`, { status }));
      const err = await failureOf(new McpSession(SERVER, TOKEN, fetch).listTools(signal()));
      expect(err.reason).toBe(reason);
      expect(err.detail).toBe(`tool server: ${status}`);
    }
  });

  it('fails on no answer, an answer to another request, an unreadable or a far too long answer', async () => {
    const offline: FetchLike = () => Promise.reject(new TypeError('Load failed'));
    expect((await failureOf(new McpSession(SERVER, '', offline).listTools(signal()))).reason).toBe('network');

    const other = mcpServer(() => jsonRpc(999, { tools: [] }));
    expect((await failureOf(new McpSession(SERVER, '', other.fetch).listTools(signal()))).reason).toBe('bad-response');

    const junk = mcpServer(() => new Response('not json', { status: 200 }));
    expect((await failureOf(new McpSession(SERVER, '', junk.fetch).listTools(signal()))).reason).toBe('bad-response');

    const huge = mcpServer(() => new Response('x'.repeat(MAX_MCP_BODY_CHARS + 10), { status: 200 }));
    const long = await failureOf(new McpSession(SERVER, '', huge.fetch).listTools(signal()));
    expect(long.detail).toContain('too long');
  });

  it('tries to start again after a failed start', async () => {
    let first = true;
    const flaky: FetchLike = async (url, init) => {
      if (first) {
        first = false;
        throw new TypeError('Load failed');
      }
      return mcpServer((body) => jsonRpc(body.id, { tools: [] })).fetch(url, init);
    };
    const session = new McpSession(SERVER, '', flaky);
    expect((await failureOf(session.listTools(signal()))).reason).toBe('network');
    expect(await session.listTools(signal())).toEqual([]);
  });

  it('passes a stop on as it is', async () => {
    const controller = new AbortController();
    const stopped: FetchLike = () => {
      controller.abort();
      return Promise.reject(new DOMException('aborted', 'AbortError'));
    };
    const err = await new McpSession(SERVER, '', stopped).listTools(controller.signal).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DOMException);
  });
});
