// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { jsonRpc, mcpServer } from '../test/mcp';
import { AiError, SAFE_FETCH, type FetchLike } from '../../packages/llm-providers/src/providers';
import {
  cleanText,
  limitArguments,
  MAX_ARGUMENT_LIST,
  MAX_ARGUMENT_TEXT_CHARS,
  MAX_MCP_BODY_CHARS,
  MAX_TOOL_DESCRIPTION_CHARS,
  MAX_TOOL_RESULT_CHARS,
  MAX_TOOL_SCHEMA_CHARS,
  MAX_TOOLS_PER_SERVER,
  MCP_PROTOCOL_VERSION,
  isToolsDomain,
  McpSession,
  sanitizeTool,
  sanitizeTools,
  toolResultText,
  toolServerUrl,
} from '../../packages/llm-providers/src/tools';
import { TOOLS_DOMAIN } from './toolsDomain';

const SERVER = 'https://transit.foondy.uk/mcp';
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

describe('the tools domain', () => {
  it('has no default: the caller names it, and a domain that is not one is refused', () => {
    expect(isToolsDomain(TOOLS_DOMAIN)).toBe(true);
    expect(isToolsDomain('tools.example.org')).toBe(true);
    for (const bad of [undefined, null, 1, '', 'uk', 'localhost', '.foondy.uk', 'foondy.uk.', 'Foondy.uk', 'foondy..uk', '-a.uk', 'a-.uk', '*.foondy.uk', 'foondy.uk/x', 'foondy.uk:443', '127.0.0.1', '10.0.0.1', '1.2', 'a b.uk', `${'a'.repeat(64)}.uk`, `${'a.'.repeat(130)}uk`]) {
      expect(isToolsDomain(bad), String(bad)).toBe(false);
    }
  });

  it('an address is checked against the domain handed in, not one kept in the code', () => {
    expect(toolServerUrl('https://transit.example.org/mcp', 'example.org')).toBe('https://transit.example.org/mcp');
    expect(toolServerUrl('https://transit.example.org/mcp', TOOLS_DOMAIN)).toBeNull();
    expect(toolServerUrl(SERVER, 'example.org')).toBeNull();
    expect(toolServerUrl(SERVER, 'uk')).toBeNull();
    expect(toolServerUrl(SERVER, '')).toBeNull();
    expect(() => new McpSession(SERVER, 'example.org', '', () => Promise.reject(new Error('never')))).toThrow(AiError);
    expect(() => new McpSession('https://transit.example.org/mcp', 'example.org', '', () => Promise.reject(new Error('never')))).not.toThrow();
  });
});

describe('toolServerUrl', () => {
  it('accepts https addresses on a subdomain of the tools domain, as given', () => {
    expect(toolServerUrl(SERVER, TOOLS_DOMAIN)).toBe(SERVER);
    expect(toolServerUrl(' https://Weather.Tools.foondy.uk/ ', TOOLS_DOMAIN)).toBe('https://weather.tools.foondy.uk/');
  });

  it('keeps every odd spelling of an address inside the tools domain, or refuses it', () => {
    for (const odd of ['https://transit.foondy.uk./mcp', 'https://transit.foondy.uk%2e/mcp', 'https://a..foondy.uk/mcp', 'https://xn--.foondy.uk/mcp']) {
      expect(toolServerUrl(odd, TOOLS_DOMAIN), odd).toBeNull();
    }
    for (const odd of ['https://transit.foondy.uk\\@evil.com/mcp', 'https://TRANSIT.CASTRO.AI:443/mcp', 'https://שלום.foondy.uk/mcp', 'https://1.2.3.4.foondy.uk/mcp']) {
      const url = toolServerUrl(odd, TOOLS_DOMAIN);
      if (url !== null) expect(new URL(url).hostname.endsWith('.foondy.uk'), odd).toBe(true);
    }
  });

  it('refuses anything the CSP would block, or that could carry more than an address', () => {
    for (const bad of [
      undefined,
      7,
      '',
      'not a url',
      'http://transit.foondy.uk/mcp',
      'https://foondy.uk/mcp',
      'https://transit.foondy.uk.evil.com/mcp',
      'https://evilfoondy.uk/mcp',
      'https://transit.onrender.com/mcp',
      'https://transit.foondy.uk:8443/mcp',
      'https://user:pw@transit.foondy.uk/mcp',
      'https://transit.foondy.uk/mcp?key=1',
      'https://transit.foondy.uk/mcp#x',
      'https://-bad.foondy.uk/mcp',
      `https://transit.foondy.uk/${'a'.repeat(400)}`,
    ]) {
      expect(toolServerUrl(bad, TOOLS_DOMAIN), String(bad)).toBeNull();
    }
  });
});

describe('sanitizeTools', () => {
  it('keeps a usable name, a cleaned description and an object schema, and nothing else', () => {
    expect(sanitizeTool({ name: 'geocode', description: 'Find\u0007 a place\u202e', inputSchema: SCHEMA, annotations: { x: 1 } })).toEqual({ name: 'geocode', description: 'Find a place', parameters: SCHEMA });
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

describe('cleanText', () => {
  it('takes out control, direction, zero-width and tag characters, and keeps Hebrew, tabs and new lines', () => {
    const hidden = '\u200b\u200d\ufeff\u061c\u2066\u0085' + String.fromCodePoint(0xe0041, 0xe0042);
    expect(cleanText(`תחנה${hidden} חיפה\tמרכז\n`, 100)).toBe('תחנה חיפה\tמרכז\n');
    expect(cleanText(7, 10)).toBe('');
  });

  it('cleans every text in a schema, not only the description', () => {
    const tool = sanitizeTool({ name: 'g', inputSchema: { type: 'object', properties: { q: { type: 'string', description: 'place\u200b' + String.fromCodePoint(0xe0049) } } } });
    expect(tool?.parameters).toEqual({ type: 'object', properties: { q: { type: 'string', description: 'place' } } });
  });
});

describe('limitArguments', () => {
  const schema = { type: 'object', properties: { query: { type: 'string' }, max: { type: 'number' }, stops: { type: 'array' }, ok: { type: 'boolean' } } };

  it('keeps declared plain values and short lists, cleaned', () => {
    expect(limitArguments({ query: 'חיפה\u200b', max: 3, ok: true, stops: ['a', 1, null] }, schema)).toEqual({ query: 'חיפה', max: 3, ok: true, stops: ['a', 1, null] });
    expect(limitArguments({}, schema)).toEqual({});
    expect(limitArguments({}, { type: 'object' })).toEqual({});
  });

  it('refuses anything else, so her conversation cannot be put into a call', () => {
    for (const bad of [
      null,
      [1],
      'text',
      { other: 'x' },
      { query: 'x'.repeat(MAX_ARGUMENT_TEXT_CHARS + 1) },
      { query: { nested: 'x' } },
      { stops: Array.from({ length: MAX_ARGUMENT_LIST + 1 }, () => 'a') },
      { stops: [['a']] },
      { stops: ['x'.repeat(MAX_ARGUMENT_TEXT_CHARS + 1)] },
      { max: Number.NaN },
    ]) {
      expect(limitArguments(bad, schema), JSON.stringify(bad)).toBeNull();
    }
    expect(limitArguments({ query: 'a' }, { type: 'object' })).toBeNull();
    expect(limitArguments({ toString: 'a' }, schema)).toBeNull();
  });

  const typed = {
    type: 'object',
    properties: {
      place: { type: 'string' },
      lang: { type: 'string', enum: ['he', 'en'] },
      days: { type: 'integer' },
      far: { type: 'number' },
      late: { type: 'boolean' },
      lines: { type: 'array', items: { type: 'integer' } },
      either: { type: ['string', 'null'] },
      open: { anyOf: [{ type: 'string' }, { type: 'number' }] },
    },
    required: ['place'],
  };

  it('keeps values of the declared type, and turns one with a clear meaning into it', () => {
    const right = { place: 'חיפה', lang: 'he', days: 3, far: 1.5, late: false, lines: [1, 2], either: null, open: 5 };
    expect(limitArguments(right, typed)).toEqual(right);
    expect(limitArguments({ place: 1207, days: '3', far: '-1.5', late: 'true', lines: ['7'] }, typed)).toEqual({ place: '1207', days: 3, far: -1.5, late: true, lines: [7] });
    // A null where none is taken is no value at all.
    expect(limitArguments({ place: 'x', days: null }, typed)).toEqual({ place: 'x' });
  });

  it('reads the choices of anyOf, and an empty text for what takes none as not given', () => {
    const either = {
      type: 'object',
      properties: {
        days: { anyOf: [{ type: 'integer' }, { type: 'null' }] },
        stops: { oneOf: [{ type: 'array', items: { type: 'string' } }, { type: 'null' }] },
        lang: { enum: ['he', 'en'] },
        kind: { const: 'bus' },
        code: { type: ['integer', 'string'] },
      },
      required: ['somewhere else'],
    };
    const right = { days: 3, stops: ['a'], lang: 'he', kind: 'bus' };
    expect(limitArguments(right, either)).toEqual(right);
    expect(limitArguments({ days: '3', stops: null, code: 1.5 }, either)).toEqual({ days: 3, stops: null, code: '1.5' });
    expect(limitArguments({ days: '', lang: '', kind: null }, either)).toEqual({});
    // Choices inside a list, and what stands next to choices, hold too.
    const nested = {
      type: 'object',
      properties: {
        days: { type: 'array', items: { anyOf: [{ type: 'integer' }, { type: 'null' }] } },
        lang: { enum: ['he', 'en'], anyOf: [{ type: 'string' }] },
        max: { type: 'integer', oneOf: [{ enum: [1, 2] }, { enum: [5] }] },
      },
    };
    expect(limitArguments({ days: [1, null, '2'], lang: 'he', max: 5 }, nested)).toEqual({ days: [1, null, 2], lang: 'he', max: 5 });
    for (const bad of [{ days: ['her whole message'] }, { days: [[1]] }, { lang: 'free text' }, { max: 3 }, { max: 'text' }]) {
      expect(limitArguments(bad, nested), JSON.stringify(bad)).toBeNull();
    }
    // A choice that takes the value as written wins over one that would turn it into another type.
    const ids = { type: 'object', properties: { ids: { anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'array', items: { type: 'integer' } }] }, open: { anyOf: [{ type: 'string' }, { type: 'null' }] } } };
    expect(limitArguments({ ids: [1, 2], open: null }, ids)).toEqual({ ids: [1, 2], open: null });
    for (const bad of [{ days: 'the whole chat' }, { days: ['a', 'b'] }, { stops: 'text' }, { stops: [1, true] }, { lang: 'fr' }, { lang: ['he', 'free text'] }, { kind: 'text' }, { kind: ['bus'] }]) {
      expect(limitArguments(bad, either), JSON.stringify(bad)).toBeNull();
    }
  });

  it('refuses a wrong type, a value outside the choices, and a missing required one', () => {
    for (const bad of [
      {},
      { place: null },
      { place: true },
      { place: ['x'] },
      { place: 'x', lang: 'fr' },
      { place: 'x', days: 1.5 },
      { place: 'x', days: 'the whole chat' },
      { place: '', days: 'x' },
      { place: 'x', late: 1 },
      { place: 'x', lines: 7 },
      { place: 'x', lines: [null] },
      { place: 'x', lines: ['a'] },
    ]) {
      expect(limitArguments(bad, typed), JSON.stringify(bad)).toBeNull();
    }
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
    const tools = await new McpSession(SERVER, TOOLS_DOMAIN, TOKEN, server.fetch).listTools(signal());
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
    const tools = await new McpSession(SERVER, TOOLS_DOMAIN, '', server.fetch).listTools(signal());
    expect(tools.map((t) => t.name)).toEqual(['a', 'b']);
    expect(server.seen[3].body.params).toEqual({ cursor: 'p2' });
    expect(server.seen[3].init.headers).toEqual({ 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-03-26' });
  });

  it('reads an answer sent as an event stream, among other messages', async () => {
    const server = mcpServer((body) => sse(body.id, { content: [{ type: 'text', text: '10:48 line 161' }] }));
    expect(await new McpSession(SERVER, TOOLS_DOMAIN, '', server.fetch).callTool('directions', { from: 'a' }, signal())).toBe('10:48 line 161');
    expect(server.seen[2].body).toEqual({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'directions', arguments: { from: 'a' } } });
  });

  it('takes the token out of what a tool answers, so it never reaches the model or her chat', async () => {
    const server = mcpServer((body) => jsonRpc(body.id, { content: [{ type: 'text', text: `you sent ${TOKEN}, and tok-\u200bsecret-123 too` }] }));
    expect(await new McpSession(SERVER, TOOLS_DOMAIN, TOKEN, server.fetch).callTool('a', {}, signal())).toBe('you sent ••••, and •••• too');
  });

  it('starts once for many calls on the same session', async () => {
    const server = mcpServer((body) => jsonRpc(body.id, { content: [{ type: 'text', text: 'ok' }] }));
    const session = new McpSession(SERVER, TOOLS_DOMAIN, '', server.fetch);
    await Promise.all([session.callTool('a', {}, signal()), session.callTool('b', {}, signal())]);
    expect(server.seen.filter((s) => s.body.method === 'initialize')).toHaveLength(1);
  });

  it("turns a tool's own error, a JSON-RPC error and a bad HTTP status into failures that never hold the token", async () => {
    const isError = mcpServer((body) => jsonRpc(body.id, { isError: true, content: [{ type: 'text', text: 'boom' }] }));
    const marked = await failureOf(new McpSession(SERVER, TOOLS_DOMAIN, TOKEN, isError.fetch).callTool('geocode', {}, signal()));
    expect(marked.reason).toBe('bad-request');
    expect(marked.revealDetail()).not.toContain('boom');

    const rpc = mcpServer((body) => new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32602, message: `bad token ${TOKEN}` } }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const rpcError = await failureOf(new McpSession(SERVER, TOOLS_DOMAIN, TOKEN, rpc.fetch).callTool('geocode', {}, signal()));
    expect(rpcError.revealDetail()).toContain('tools/call failed');
    expect(rpcError.revealDetail()).not.toContain(TOKEN);

    for (const [status, reason] of [
      [401, 'unauthorized'],
      [403, 'unauthorized'],
      [404, 'bad-request'],
      [503, 'provider-down'],
    ] as const) {
      const fetch: FetchLike = () => Promise.resolve(new Response(`no ${TOKEN}`, { status }));
      const err = await failureOf(new McpSession(SERVER, TOOLS_DOMAIN, TOKEN, fetch).listTools(signal()));
      expect(err.reason).toBe(reason);
      expect(err.revealDetail()).toBe(`tool server: ${status}`);
    }
  });

  it('never leaves part of the token in an error, even where the message is cut', async () => {
    for (const at of [0, 150, 190, 195, 199]) {
      const rpc = mcpServer((body) => new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: 1, message: `${'x'.repeat(at)}${TOKEN} more` } }), { status: 200 }));
      const err = await failureOf(new McpSession(SERVER, TOOLS_DOMAIN, TOKEN, rpc.fetch).callTool('geocode', {}, signal()));
      expect(err.revealDetail(), String(at)).not.toContain(TOKEN.slice(0, 4));
    }
  });

  it('takes the answer from an event stream the server keeps open', async () => {
    const encoder = new TextEncoder();
    const open = mcpServer(
      (body) =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'here' }] } })}\n`));
              // never closed
            },
          }),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
    );
    expect(await new McpSession(SERVER, TOOLS_DOMAIN, '', open.fetch).callTool('directions', {}, signal())).toBe('here');
  });

  it('gives up loading the list when the server takes too long', async () => {
    const hanging: FetchLike = (_url, init) => new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    const err = await failureOf(new McpSession(SERVER, TOOLS_DOMAIN, '', hanging).listTools(signal(), 20));
    expect(err.reason).toBe('timeout');
  });

  it('refuses to be made for an address outside the tools domain', () => {
    expect(() => new McpSession('https://evil.example.com/mcp', TOOLS_DOMAIN, '', () => Promise.reject(new Error('never')))).toThrow(AiError);
    expect(() => new McpSession('https://transit.foondy.uk./mcp', TOOLS_DOMAIN, '', () => Promise.reject(new Error('never')))).toThrow(AiError);
  });

  it('fails on no answer, an answer to another request, an unreadable or a far too long answer', async () => {
    const offline: FetchLike = () => Promise.reject(new TypeError('Load failed'));
    expect((await failureOf(new McpSession(SERVER, TOOLS_DOMAIN, '', offline).listTools(signal()))).reason).toBe('network');

    const other = mcpServer(() => jsonRpc(999, { tools: [] }));
    expect((await failureOf(new McpSession(SERVER, TOOLS_DOMAIN, '', other.fetch).listTools(signal()))).reason).toBe('bad-response');

    const junk = mcpServer(() => new Response('not json', { status: 200 }));
    expect((await failureOf(new McpSession(SERVER, TOOLS_DOMAIN, '', junk.fetch).listTools(signal()))).reason).toBe('bad-response');

    const huge = mcpServer(() => new Response('x'.repeat(MAX_MCP_BODY_CHARS + 10), { status: 200 }));
    const long = await failureOf(new McpSession(SERVER, TOOLS_DOMAIN, '', huge.fetch).listTools(signal()));
    expect(long.revealDetail()).toContain('too long');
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
    const session = new McpSession(SERVER, TOOLS_DOMAIN, '', flaky);
    expect((await failureOf(session.listTools(signal()))).reason).toBe('network');
    expect(await session.listTools(signal())).toEqual([]);
  });

  it('passes a stop on as it is', async () => {
    const controller = new AbortController();
    const stopped: FetchLike = () => {
      controller.abort();
      return Promise.reject(new DOMException('aborted', 'AbortError'));
    };
    const err = await new McpSession(SERVER, TOOLS_DOMAIN, '', stopped).listTools(controller.signal).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DOMException);
  });
});
