import { AiError, SAFE_FETCH, type FetchLike } from './providers';

/**
 * Tools from MCP servers (Model Context Protocol, Streamable HTTP), called from the phone.
 * The parent adds a server by its address; it must be on the owner's tools domain, which is
 * also the one wildcard in the CSP's connect-src (vercel.json), so nothing typed on the phone
 * can send anything elsewhere. What a server says is cleaned here before it is stored, shown
 * or sent to a model.
 * Spec: https://modelcontextprotocol.io/specification/2025-06-18/basic/transports#streamable-http
 */

/** The owner's domain for tool servers (working name). The CSP allows `https://*.` + this, and nothing else for tools. */
export const TOOLS_DOMAIN = 'castro.ai';
/** The CSP source for tool servers, as vercel.json lists it (securityHeaders.test.ts checks it). */
export const TOOLS_CSP_SOURCE = `https://*.${TOOLS_DOMAIN}`;

/** The protocol version the phone asks for; the server answers with the one it speaks. */
export const MCP_PROTOCOL_VERSION = '2025-06-18';

export const MAX_TOOL_SERVERS = 10;
export const MAX_TOOLS_PER_SERVER = 50;
export const MAX_TOOL_NAME_CHARS = 64;
export const MAX_TOOL_DESCRIPTION_CHARS = 1_024;
/** A tool's schema, as JSON; a longer one is dropped with its tool. */
export const MAX_TOOL_SCHEMA_CHARS = 8_000;
/** What one tool result may put in front of the model; the rest is cut. */
export const MAX_TOOL_RESULT_CHARS = 16_000;
/** A server's whole answer to one request; more isn't downloaded. */
export const MAX_MCP_BODY_CHARS = 1024 * 1024;
export const MAX_TOKEN_CHARS = 500;
export const MAX_SERVER_URL_CHARS = 300;
/** Pages of `tools/list` read at most. */
const MAX_LIST_PAGES = 5;

/** A tool as it is stored and offered to a model. */
export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema of its arguments: always an object schema. */
  parameters: Record<string, unknown>;
}

/** A tool the parent turned on, as a call uses it: with the server that has it and that server's token. */
export interface EnabledTool {
  server: string;
  /** Sent only to `server`; empty = none. */
  token: string;
  spec: ToolSpec;
}

const TOOL_NAME = /^[A-Za-z0-9_-]+$/;
const HOST_LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

/**
 * The server's address as it may be saved and called: `https`, on a subdomain of the tools
 * domain, on the usual port, with no user name, password, query or fragment. null otherwise.
 */
export function toolServerUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.trim() === '' || raw.length > MAX_SERVER_URL_CHARS) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '' || url.search !== '' || url.hash !== '') return null;
  const host = url.hostname;
  if (!host.endsWith(`.${TOOLS_DOMAIN}`)) return null;
  const sub = host.slice(0, -(TOOLS_DOMAIN.length + 1));
  if (sub === '' || !sub.split('.').every((label) => HOST_LABEL.test(label))) return null;
  return url.href;
}

/** Text from a server as it may be shown or sent: no control characters, cut to `max`. */
function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f‎‏‪-‮⁦-⁩]/g, '').slice(0, max);
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** One tool as it may be kept, or null: a usable name, an object schema of a sane size. */
export function sanitizeTool(raw: unknown): ToolSpec | null {
  const { name, description, inputSchema, parameters } = record(raw);
  if (typeof name !== 'string' || name.length === 0 || name.length > MAX_TOOL_NAME_CHARS || !TOOL_NAME.test(name)) return null;
  const schema = record(inputSchema ?? parameters);
  if (schema.type !== 'object') return null;
  let json: string;
  try {
    json = JSON.stringify(schema);
  } catch {
    return null;
  }
  if (json.length > MAX_TOOL_SCHEMA_CHARS) return null;
  return { name, description: cleanText(description, MAX_TOOL_DESCRIPTION_CHARS).trim(), parameters: JSON.parse(json) as Record<string, unknown> };
}

/** A list of tools as it may be kept: each cleaned, each name once, at most `MAX_TOOLS_PER_SERVER`. */
export function sanitizeTools(raw: unknown): ToolSpec[] {
  const tools: ToolSpec[] = [];
  const seen = new Set<string>();
  for (const entry of Array.isArray(raw) ? raw : []) {
    if (tools.length >= MAX_TOOLS_PER_SERVER) break;
    const tool = sanitizeTool(entry);
    if (!tool || seen.has(tool.name)) continue;
    seen.add(tool.name);
    tools.push(tool);
  }
  return tools;
}

/** A tool's answer as the model gets it: the text parts joined, or the structured result as JSON, cut. */
export function toolResultText(result: unknown): string {
  const { content, structuredContent } = record(result);
  const texts = (Array.isArray(content) ? content : [])
    .map((part) => record(part))
    .filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text as string);
  let text = texts.join('\n');
  if (text.trim() === '' && structuredContent !== undefined) {
    try {
      text = JSON.stringify(structuredContent) ?? '';
    } catch {
      text = '';
    }
  }
  return cleanText(text, MAX_TOOL_RESULT_CHARS);
}

/** The kind of failure only ("TypeError"), never its text. */
function errorName(err: unknown): string {
  return err instanceof Error ? err.name : 'Error';
}

/** Reads at most `max` characters of a response. */
async function readLimited(response: Response, max: number): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  try {
    while (text.length <= max) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return text;
}

/** The JSON-RPC answer with this id, from a JSON body or from an event stream ("data:" lines). */
function answerFrom(text: string, contentType: string, id: number): Record<string, unknown> | null {
  const candidates = contentType.includes('text/event-stream')
    ? text
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
    : [text];
  for (const candidate of candidates) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      continue;
    }
    for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
      const value = record(message);
      if (value.id === id) return value;
    }
  }
  return null;
}

/**
 * One conversation with one tool server: `initialize` first, then requests. Every request
 * carries the token (if any) to this server only, never follows a redirect, sends no cookies
 * and keeps nothing in the cache. Failures are AiErrors; their detail never holds the token.
 */
export class McpSession {
  private nextId = 1;
  private sessionId: string | null = null;
  private protocol = MCP_PROTOCOL_VERSION;
  /** After `initialize` answered: from then on every request names the protocol version. */
  private initialized = false;
  private ready: Promise<void> | null = null;

  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly fetchFn: FetchLike,
  ) {}

  private headers(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(this.initialized ? { 'MCP-Protocol-Version': this.protocol } : {}),
      ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}),
      ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
    };
  }

  private redact(text: string): string {
    return this.token ? text.split(this.token).join('••••') : text;
  }

  private async post(body: unknown, signal: AbortSignal): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetchFn(this.url, { method: 'POST', headers: this.headers(), body: JSON.stringify(body), signal, ...SAFE_FETCH });
    } catch (err) {
      if (signal.aborted) throw err;
      throw new AiError('network', `tool server: ${errorName(err)}`);
    }
    if (!response.ok && response.status !== 202) {
      await response.body?.cancel().catch(() => undefined);
      const reason = response.status === 401 || response.status === 403 ? 'unauthorized' : response.status >= 500 ? 'provider-down' : 'bad-request';
      throw new AiError(reason, `tool server: ${response.status}`);
    }
    return response;
  }

  /** Sends one request and returns its `result`. */
  private async request(method: string, params: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    const response = await this.post({ jsonrpc: '2.0', id, method, params }, signal);
    const session = response.headers.get('mcp-session-id');
    if (session && /^[\x21-\x7e]{1,200}$/.test(session)) this.sessionId = session;
    let text: string;
    try {
      text = await readLimited(response, MAX_MCP_BODY_CHARS);
    } catch (err) {
      if (signal.aborted) throw err;
      throw new AiError('network', `tool server: ${errorName(err)}`);
    }
    if (text.length > MAX_MCP_BODY_CHARS) throw new AiError('bad-response', 'tool server: answer too long');
    const answer = answerFrom(text, response.headers.get('content-type') ?? '', id);
    if (!answer) throw new AiError('bad-response', `tool server: no answer to ${method}`);
    if (answer.error !== undefined) {
      const message = cleanText(record(answer.error).message, 200);
      throw new AiError('bad-request', this.redact(`tool server: ${method} failed${message ? `: ${message}` : ''}`));
    }
    return record(answer.result);
  }

  private connect(signal: AbortSignal): Promise<void> {
    this.ready ??= (async () => {
      const result = await this.request('initialize', { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'kid-llm', version: '1' } }, signal);
      if (typeof result.protocolVersion === 'string' && /^[0-9-]{1,20}$/.test(result.protocolVersion)) this.protocol = result.protocolVersion;
      this.initialized = true;
      const done = await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' }, signal);
      await done.body?.cancel().catch(() => undefined);
    })();
    // A failed start can be tried again by the next request.
    this.ready.catch(() => {
      this.ready = null;
    });
    return this.ready;
  }

  /** The server's tools, cleaned (`sanitizeTools`). */
  async listTools(signal: AbortSignal): Promise<ToolSpec[]> {
    await this.connect(signal);
    const all: unknown[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const result = await this.request('tools/list', cursor ? { cursor } : {}, signal);
      if (Array.isArray(result.tools)) all.push(...result.tools);
      cursor = typeof result.nextCursor === 'string' && result.nextCursor !== '' ? result.nextCursor : undefined;
      if (!cursor || all.length >= MAX_TOOLS_PER_SERVER) break;
    }
    return sanitizeTools(all);
  }

  /** Calls one tool and returns its answer as text for the model. A result the tool marks as an error is a failure. */
  async callTool(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<string> {
    await this.connect(signal);
    const result = await this.request('tools/call', { name, arguments: args }, signal);
    if (result.isError === true) throw new AiError('bad-request', `tool ${name} said it failed`);
    return toolResultText(result);
  }
}
