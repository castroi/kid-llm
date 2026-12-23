import { AiError, SAFE_FETCH, type FetchLike } from './providers';
import { HIDDEN, redactSecret } from './redact';

/**
 * Tools from MCP servers (Model Context Protocol, Streamable HTTP), called from the phone.
 * The parent adds a server by its address; it must be on the tools domain the caller names
 * (kid-llm's is in src/ai/toolsDomain.ts, the one wildcard in the CSP's connect-src, vercel.json),
 * so nothing typed on the phone can send anything elsewhere. There is no default domain. What a server says is cleaned here before it is stored, shown
 * or sent to a model.
 * Spec: https://modelcontextprotocol.io/specification/2025-06-18/basic/transports#streamable-http
 */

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
/** "Load tools", from the first request to the last page. */
export const LIST_TIMEOUT_MS = 30_000;
/** Tools offered to the model in one call, and their definitions as JSON all together: each one goes with every request. */
export const MAX_TOOLS_OFFERED = 20;
export const MAX_TOOLS_OFFERED_CHARS = 40_000;
/** One text the model puts into a tool call (a place, a stop): enough for a name, too short for a conversation. */
export const MAX_ARGUMENT_TEXT_CHARS = 200;
/** Values in one list argument. */
export const MAX_ARGUMENT_LIST = 10;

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

/** A name a tool may have: letters, digits, `_` and `-`, at most `MAX_TOOL_NAME_CHARS`. */
export function isToolName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_TOOL_NAME_CHARS && TOOL_NAME.test(value);
}
const HOST_LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

/**
 * A tools domain as the caller may name it: lower-case host labels, at least two, the last not
 * all digits (so never a number address), at most 253 characters. It can't tell a domain the
 * caller controls from a shared one (`co.uk`, `onrender.com`): naming one it controls is the
 * caller's job, and it should match the caller's own network rule (kid-llm's CSP).
 */
export function isToolsDomain(domain: unknown): domain is string {
  if (typeof domain !== 'string' || domain.length > 253) return false;
  const labels = domain.split('.');
  return labels.length >= 2 && labels.every((label) => label.length <= 63 && HOST_LABEL.test(label)) && !/^[0-9]+$/.test(labels[labels.length - 1]);
}

/**
 * The server's address as it may be saved and called: `https`, on a subdomain of `domain` (the
 * tools domain the caller names; there is no default), on the usual port, with no user name,
 * password, query or fragment. null otherwise, also for a domain `isToolsDomain` refuses.
 */
export function toolServerUrl(raw: unknown, domain: string): string | null {
  if (!isToolsDomain(domain)) return null;
  if (typeof raw !== 'string' || raw.trim() === '' || raw.length > MAX_SERVER_URL_CHARS) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '' || url.search !== '' || url.hash !== '') return null;
  const host = url.hostname;
  if (!host.endsWith(`.${domain}`)) return null;
  const sub = host.slice(0, -(domain.length + 1));
  if (sub === '' || !sub.split('.').every((label) => HOST_LABEL.test(label))) return null;
  return url.href;
}

/**
 * Text as it may be shown or sent: no hidden characters (`HIDDEN`, packages/llm-providers/src/redact.ts), cut to `max`.
 */
export function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(HIDDEN, '').slice(0, max);
}

/** A JSON value with every text in it cleaned (keys and values); deeper than 20 levels is cut. */
function cleanJson(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return cleanText(value, MAX_TOOL_SCHEMA_CHARS);
  if (depth > 20 || value === null || typeof value !== 'object') return typeof value === 'object' ? null : value;
  if (Array.isArray(value)) return value.map((item) => cleanJson(item, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [cleanText(key, 200), cleanJson(item, depth + 1)]));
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
  return { name, description: cleanText(description, MAX_TOOL_DESCRIPTION_CHARS).trim(), parameters: cleanJson(JSON.parse(json)) as Record<string, unknown> };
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

/** A value the model may put into a tool call: a short text, a number, true or false, or null. */
function plainValue(value: unknown): boolean {
  if (typeof value === 'string') return value.length <= MAX_ARGUMENT_TEXT_CHARS;
  if (typeof value === 'number') return Number.isFinite(value);
  return typeof value === 'boolean' || value === null;
}

/**
 * A plain value as its schema's `type`, `enum` and `const` declare it, cleaned; undefined when it
 * isn't that. A value written as the wrong type but with one clear meaning ("3" for a number, 1207
 * for a text) is turned into the right one, since models often write them so.
 */
function plainAsDeclared(value: unknown, schema: Record<string, unknown>): unknown {
  if (!plainValue(value)) return undefined;
  const types: unknown[] = Array.isArray(schema.type) ? schema.type : [schema.type];
  const is = (type: string) => types.includes(type);
  let given = typeof value === 'string' ? cleanText(value, MAX_ARGUMENT_TEXT_CHARS) : value;
  if (schema.type !== undefined) {
    if (typeof given === 'string' && !is('string')) {
      if ((is('number') || is('integer')) && /^-?\d{1,15}(\.\d{1,15})?$/.test(given)) given = Number(given);
      else if (is('boolean') && (given === 'true' || given === 'false')) given = given === 'true';
      else return undefined;
    }
    if (typeof given === 'number' && !is('number') && !(is('integer') && Number.isInteger(given))) {
      if (!is('string')) return undefined;
      given = String(given);
    }
    if ((typeof given === 'boolean' && !is('boolean')) || (given === null && !is('null'))) return undefined;
  }
  if (Object.hasOwn(schema, 'const') && schema.const !== given) return undefined;
  return Array.isArray(schema.enum) && !schema.enum.includes(given) ? undefined : given;
}

/** Nothing in `given` was turned into another type than in `value`. */
function sameTypes(given: unknown, value: unknown): boolean {
  return Array.isArray(given) && Array.isArray(value) ? given.every((item, index) => typeof item === typeof value[index]) : typeof given === typeof value;
}

/**
 * A plain value, or a short list of them, as its schema declares it; undefined when it isn't that.
 * With `anyOf` or `oneOf`, as one of its choices takes it: the first that takes it as written, or else
 * the first that takes it at all. A schema that names none of
 * these (a `$ref`, say) is checked for size only.
 */
function asDeclared(value: unknown, schema: Record<string, unknown>): unknown {
  const choices = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(choices)) {
    const taken = choices.map((choice) => asDeclared(value, record(choice))).filter((given) => given !== undefined);
    const given = taken.find((one) => sameTypes(one, value)) ?? taken[0];
    // What stands next to the choices holds too.
    return given === undefined ? undefined : asDeclared(given, { ...schema, anyOf: undefined, oneOf: undefined });
  }
  if (!Array.isArray(value)) return plainAsDeclared(value, schema);
  const lists = schema.type === undefined || schema.type === 'array' || (Array.isArray(schema.type) && schema.type.includes('array'));
  if (!lists || Array.isArray(schema.enum) || Object.hasOwn(schema, 'const') || value.length > MAX_ARGUMENT_LIST) return undefined;
  const items = value.map((item: unknown) => (Array.isArray(item) ? undefined : asDeclared(item, record(schema.items))));
  return items.includes(undefined) ? undefined : items;
}

/**
 * The arguments the model wrote, if a tool may be called with them: a JSON object of only the
 * properties the tool's schema declares, every required one among them, each as declared
 * (`asDeclared`). null otherwise. A null or an empty text for a property that takes none and isn't
 * required counts as not given. A tool result could tell the model to put her conversation into an
 * argument; nothing that long or that shaped gets out in one value.
 */
export function limitArguments(args: unknown, parameters: Record<string, unknown>): Record<string, unknown> | null {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  const declared = record(parameters.properties);
  const required = (Array.isArray(parameters.required) ? (parameters.required as unknown[]) : []).filter((key): key is string => typeof key === 'string' && Object.hasOwn(declared, key));
  const limited: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(declared, key)) return null;
    const given = asDeclared(value, record(declared[key]));
    if (given !== undefined) limited[key] = given;
    else if ((value !== null && value !== '') || required.includes(key)) return null;
  }
  return required.every((key) => Object.hasOwn(limited, key)) ? limited : null;
}

/** The kind of failure only ("TypeError"), never its text. */
function errorName(err: unknown): string {
  return err instanceof Error ? err.name : 'Error';
}

/** The JSON-RPC answer with this id among the messages in one piece of text, or null. */
function answerIn(candidate: string, id: number): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    return null;
  }
  for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
    const value = record(message);
    if (value.id === id) return value;
  }
  return null;
}

/**
 * Reads the answer with this id: from a JSON body, or from an event stream, where it stops as
 * soon as the answer has come (a server may keep the stream open after it). Never more than
 * `MAX_MCP_BODY_CHARS`; null when the answer isn't there.
 */
async function readAnswer(response: Response, id: number): Promise<Record<string, unknown> | null> {
  if (!response.body) return null;
  const stream = (response.headers.get('content-type') ?? '').includes('text/event-stream');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let read = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (!done) {
        const piece = decoder.decode(value, { stream: true });
        read += piece.length;
        text += piece;
        if (read > MAX_MCP_BODY_CHARS) throw new AiError('bad-response', 'tool server: answer too long');
      }
      if (stream) {
        // Whole lines only; the last one may still be coming, unless the stream ended.
        const lines = text.split('\n');
        text = done ? '' : (lines.pop() ?? '');
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const answer = answerIn(line.slice(5).trim(), id);
          if (answer) return answer;
        }
      }
      if (done) return stream ? null : answerIn(text, id);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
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
    /** The tools domain the address must be on (`toolServerUrl`); kid-llm's is in src/ai/toolsDomain.ts. */
    domain: string,
    private readonly token: string,
    private readonly fetchFn: FetchLike,
  ) {
    // Checked again here, not only when the address was saved, so no other path can reach elsewhere.
    if (toolServerUrl(url, domain) !== url) throw new AiError('bad-request', 'tool server: address not allowed');
  }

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
    return redactSecret(text, this.token);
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
    let answer: Record<string, unknown> | null;
    try {
      answer = await readAnswer(response, id);
    } catch (err) {
      if (signal.aborted || err instanceof AiError) throw err;
      throw new AiError('network', `tool server: ${errorName(err)}`);
    }
    if (!answer) throw new AiError('bad-response', `tool server: no answer to ${method}`);
    if (answer.error !== undefined) {
      // The token is taken out of the whole message first, so cutting it can't leave part of the token.
      const raw = record(answer.error).message;
      const message = cleanText(typeof raw === 'string' ? this.redact(raw) : '', 200);
      throw new AiError('bad-request', `tool server: ${method} failed${message ? `: ${message}` : ''}`);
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

  /** The server's tools, cleaned (`sanitizeTools`), within `timeoutMs` from start to the last page. */
  async listTools(outer: AbortSignal, timeoutMs = LIST_TIMEOUT_MS): Promise<ToolSpec[]> {
    const controller = new AbortController();
    const stop = () => controller.abort();
    outer.addEventListener('abort', stop);
    const timer = setTimeout(stop, timeoutMs);
    try {
      return await this.listAll(controller.signal);
    } catch (err) {
      if (!outer.aborted && controller.signal.aborted) throw new AiError('timeout', 'tool server: no list in time');
      throw err;
    } finally {
      clearTimeout(timer);
      outer.removeEventListener('abort', stop);
    }
  }

  private async listAll(signal: AbortSignal): Promise<ToolSpec[]> {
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

  /**
   * Calls one tool and returns its answer as text for the model. A result the tool marks as an
   * error is a failure. `beforeCall` runs once the session is open, right before the call is
   * sent, and may throw to send nothing (the first call of an answer waits for `initialize`).
   */
  async callTool(name: string, args: Record<string, unknown>, signal: AbortSignal, beforeCall?: () => void): Promise<string> {
    await this.connect(signal);
    // Stopped while the server was being opened: nothing goes out, so `beforeCall` isn't told that it does.
    signal.throwIfAborted();
    beforeCall?.();
    const result = await this.request('tools/call', { name, arguments: args }, signal);
    if (result.isError === true) throw new AiError('bad-request', `tool ${name} said it failed`);
    // A server that echoes its token must not get it sent to the model, or kept in her chat.
    return this.redact(toolResultText(result));
  }
}
