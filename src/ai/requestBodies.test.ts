// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { jsonRpc, mcpServer } from '../test/mcp';
import { AI_PROVIDERS } from '../../packages/llm-providers/src/catalog';
import type { ChatMessage, FetchLike } from '../../packages/llm-providers/src/providers';
import { sendChat, type ChatRequest } from './send';
import type { EnabledTool } from '../../packages/llm-providers/src/tools';

/**
 * What `sendChat` sends, request by request, for many kinds of call, kept as a snapshot. It pins
 * down every request body (and what the answer and the memory mark come back as), so moving code
 * between files can be shown to change nothing that leaves the phone.
 */

const NOW = new Date('2026-11-15T08:00:00Z');
const CHAT = AI_PROVIDERS.venice.endpoints.chat;
const SERVER = 'https://transit.foondy.uk/mcp';
const SCHEMA = { type: 'object', properties: { query: { type: 'string' } } };
const GEOCODE: EnabledTool = { server: SERVER, token: 'tok-123', spec: { name: 'geocode', description: 'Find a place', parameters: SCHEMA } };
const DONE = 'data: [DONE]\n\n';

const piece = (content: string, finish: string | null = null) => `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: finish }] })}\n\n`;
const asks = (id: string, name: string, args: string) => [
  `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: args } }] }, finish_reason: null }] })}\n\n`,
  `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`,
  DONE,
];

const QUESTION: ChatMessage = { role: 'user', content: 'איפה התחנה?' };
const PICTURE: ChatMessage = { role: 'user', content: 'מה יש בתמונה?', files: [{ kind: 'image', bytes: new Uint8Array([255, 216, 255, 224]).buffer, number: 1 }] };
const EARLIER: ChatMessage[] = [
  { role: 'user', content: 'איפה חיפה?' },
  { role: 'assistant', content: '', toolCalls: [{ id: 'call_0', name: 'geocode', arguments: '{"query":"חיפה"}' }] },
  { role: 'tool', content: 'Haifa', toolCallId: 'call_0' },
  { role: 'assistant', content: 'חיפה בצפון.' },
];

/** Runs one call against a fake Venice (and tool server), and returns everything that left the phone. */
async function run(extra: Partial<ChatRequest>, replies: string[][] = [[piece('שלום', 'stop'), DONE]]) {
  const server = mcpServer((body) => jsonRpc(body.id, { content: [{ type: 'text', text: 'Haifa Center 32.82,34.99' }] }));
  const sent: unknown[] = [];
  let chats = 0;
  const fetch: FetchLike = (url, init) => {
    if (url === CHAT) {
      sent.push({ url, headers: init.headers, body: JSON.parse(init.body as string) as unknown });
      const parts = replies[chats++] ?? [piece('?', 'stop'), DONE];
      return Promise.resolve(new Response(parts.join(''), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }));
    }
    sent.push({ url, body: JSON.parse((init.body as string | undefined) ?? 'null') as unknown });
    return server.fetch(url, init);
  };
  let memoryMarked = 0;
  const req: ChatRequest = { signal: new AbortController().signal, provider: 'venice', model: 'chat-model', systemPrompt: 'Call her Noa.', messages: [QUESTION], apiKey: ' sk-test ', onDelta: () => undefined, onMemory: () => memoryMarked++, fetch, now: NOW, ...extra };
  const outcome = await sendChat(req).then(
    (answer) => ({ answer }),
    (err: unknown) => ({ failed: err instanceof Error ? err.message : String(err) }),
  );
  return { sent, outcome, memoryMarked };
}

const CASES: [string, Partial<ChatRequest>, string[][]?][] = [
  ['her chat', {}],
  ['her chat with memory', { kidMemory: ['She likes cats.'] }],
  ['her chat with memory, to a model that always searches', { kidMemory: ['She likes cats.'], model: 'perplexity/sonar' }],
  ['her search', { webSearch: true, kidMemory: ['She likes cats.'], messages: [...EARLIER, QUESTION] }],
  ['her chat with a picture', { messages: [PICTURE], kidMemory: ['She likes cats.'] }],
  ['her chat with earlier tool turns, no tools', { messages: [...EARLIER, QUESTION] }],
  ['her tools mode, one round then an answer', { tools: [GEOCODE], kidMemory: ['She likes cats.'], messages: [...EARLIER, QUESTION] }, [asks('call_1', 'geocode', '{"query":"תל אביב"}'), [piece('בתל אביב.', 'stop'), DONE]]],
  ['her tools mode with a picture', { tools: [GEOCODE], messages: [PICTURE] }],
  ['her tools mode, a tool that is not on', { tools: [GEOCODE] }, [asks('call_1', 'teleport', '{}'), [piece('לא יכולה.', 'stop'), DONE]]],
  ['her tools mode to the limit', { tools: [GEOCODE] }, [...Array.from({ length: 6 }, (_, i) => asks(`call_${i}`, 'geocode', '{"query":"x"}')), [piece('סוף', 'stop'), DONE]]],
  ['her tools mode, answering on the last pass', { tools: [GEOCODE] }, [...Array.from({ length: 5 }, (_, i) => asks(`call_${i}`, 'geocode', '{"query":"x"}')), [piece('סוף', 'stop'), DONE]]],
  ['her chat, e2ee asked but with tools', { tools: [GEOCODE], e2ee: true }],
  ['a parent’s chat with notes and a skill', { kidUse: false, parentSystemPrompt: 'Be brief.', parentMemory: ['I use Obsidian.'], skillPrompt: 'Answer in bullets.', kidMemory: ['She likes cats.'] }],
  ['a parent’s search left to the model', { kidUse: false, webSearch: 'auto', parentMemory: ['I use Obsidian.'], skillPrompt: 'Answer in bullets.' }],
  ['a parent’s chat with zdr', { kidUse: false, zdr: true }],
  ['her chat answered with nothing', {}, [[DONE]]],
  ['her chat refused by the filter', {}, [[piece('', 'content_filter'), DONE]]],
];

describe('what sendChat sends', () => {
  it.each(CASES)('%s', async (_name, extra, replies) => {
    expect(await run(extra, replies)).toMatchSnapshot();
  });
});
