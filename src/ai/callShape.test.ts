// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { AiProviderId } from '../../packages/llm-providers/src/catalog';
import { ADAPTERS, AiError, type ChatCall, type ChatMessage, type FetchLike } from '../../packages/llm-providers/src/providers';
import { sendChat, type ChatRequest } from './send';
import type { EnabledTool, ToolSpec } from '../../packages/llm-providers/src/tools';

const KEY = 'sk-test';
const SPEC: ToolSpec = { name: 'geocode', description: 'Find a place', parameters: { type: 'object', properties: { query: { type: 'string' } } } };
const TOOL: EnabledTool = { server: 'https://transit.foondy.uk/mcp', token: '', spec: SPEC };
const PROVIDERS: AiProviderId[] = ['venice', 'payperq'];

const QUESTION: ChatMessage = { role: 'user', content: 'איפה התחנה?' };
const WITH_FILE: ChatMessage = { role: 'user', content: 'מה יש בתמונה?', files: [{ kind: 'image', bytes: new Uint8Array([255, 216, 255]).buffer, number: 1 }] };
/** An earlier round of the tools mode: the model asked for a tool and the tool answered. */
const TOOL_TURNS: ChatMessage[] = [
  { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'geocode', arguments: '{"query":"תל אביב"}' }] },
  { role: 'tool', content: 'Tel Aviv', toolCallId: 'call_1' },
];
const TOOL_ASKED: ChatMessage[] = [TOOL_TURNS[0]];
const TOOL_ANSWER: ChatMessage[] = [TOOL_TURNS[1]];

/** Records every request and answers each with a server error, so a call that got past the checks fails afterwards. */
function recording(): { fetch: FetchLike; urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    fetch: (url) => {
      urls.push(url);
      return Promise.resolve(new Response('no', { status: 500 }));
    },
  };
}

function chat(fetch: FetchLike, extra: Partial<ChatCall>): ChatCall {
  return { model: 'openai/gpt-test', systemPrompt: '', messages: [QUESTION], apiKey: KEY, signal: new AbortController().signal, fetch, webSearch: false, e2ee: false, onDelta: () => undefined, onAlive: () => undefined, ...extra };
}

async function refusal(promise: Promise<unknown>): Promise<AiError> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(AiError);
  return err as AiError;
}

/** Calls whose parts don't belong together: `sendChat` never makes one. */
const UNSHAPED: [string, Partial<ChatCall>][] = [
  ['the model deciding when to search, without a search', { webSearchAuto: true }],
  ['a search with a file', { webSearch: true, messages: [WITH_FILE] }],
  ['a search with earlier tool turns', { webSearch: true, messages: [QUESTION, ...TOOL_TURNS, QUESTION] }],
  ['a search with a tool request alone', { webSearch: true, messages: [QUESTION, ...TOOL_ASKED, QUESTION] }],
  ['tools with a search', { webSearch: true, tools: [SPEC] }],
  ['tools with a file', { tools: [SPEC], messages: [WITH_FILE] }],
  ['earlier tool turns without tools', { messages: [QUESTION, ...TOOL_TURNS, QUESTION] }],
  ['a tool answer alone without tools', { messages: [QUESTION, ...TOOL_ANSWER, QUESTION] }],
  ['a tool request alone without tools', { messages: [QUESTION, ...TOOL_ASKED, QUESTION] }],
];

describe('a chat call whose parts do not belong together is refused, and nothing is sent', () => {
  it.each(PROVIDERS)('%s', async (provider) => {
    for (const [name, extra] of UNSHAPED) {
      const { fetch, urls } = recording();
      expect((await refusal(ADAPTERS[provider].streamChat(chat(fetch, extra)))).reason, name).toBe('bad-request');
      expect(urls, name).toEqual([]);
    }
  });

  it('Venice refuses them with end-to-end encryption too', async () => {
    for (const [name, extra] of UNSHAPED) {
      const { fetch, urls } = recording();
      expect((await refusal(ADAPTERS.venice.streamChat(chat(fetch, { ...extra, e2ee: true })))).reason, name).toBe('bad-request');
      expect(urls, name).toEqual([]);
    }
  });

  it('PayPerQ refuses the model deciding when to search, also with a search: only Venice offers it', async () => {
    const { fetch, urls } = recording();
    expect((await refusal(ADAPTERS.payperq.streamChat(chat(fetch, { webSearch: true, webSearchAuto: true })))).reason).toBe('bad-request');
    expect(urls).toEqual([]);
  });
});

describe('every call sendChat makes still reaches the provider', () => {
  it.each(PROVIDERS)('%s: search off, on and left to the model; with and without a file, earlier tool turns and tools', async (provider) => {
    let made = 0;
    for (const webSearch of [false, true, 'auto'] as const) {
      // Only Venice lets the model decide; sendChat refuses it for any other provider itself.
      if (webSearch === 'auto' && provider !== 'venice') continue;
      for (const file of [false, true]) {
        for (const turns of [false, true]) {
          for (const tools of [[], [TOOL]]) {
            for (const e2ee of provider === 'venice' ? [false, true] : [false]) {
              const { fetch, urls } = recording();
              const messages = [...(turns ? [QUESTION, ...TOOL_TURNS] : []), file ? WITH_FILE : QUESTION];
              const req: ChatRequest = { signal: new AbortController().signal, provider, model: 'openai/gpt-test', systemPrompt: '', messages, apiKey: KEY, onDelta: () => undefined, fetch, webSearch, tools, e2ee, now: new Date('2026-11-15T08:00:00Z') };
              const err = await refusal(sendChat(req));
              const shape = `search ${String(webSearch)}, file ${String(file)}, tool turns ${String(turns)}, tools ${tools.length}, e2ee ${String(e2ee)}`;
              expect(err.revealDetail(), shape).not.toMatch(/search call|tools never|tool turns go only|needs web search/);
              expect(urls.length, shape).toBeGreaterThan(0);
              made++;
            }
          }
        }
      }
    }
    expect(made).toBe(provider === 'venice' ? 48 : 16);
  });
});
