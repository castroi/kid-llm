// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { jsonRpc, mcpServer } from '../test/mcp';
import { AI_PROVIDERS } from '../../packages/llm-providers/src/catalog';
import { CHAT_TOTAL_TIMEOUT_MS, DEFAULT_BUDGET, MAX_TOOL_ARGUMENTS_PER_ANSWER, MAX_TOOL_CALLS_PER_ROUND, MAX_TOOL_ROUNDS, runChat, shapeCall, TOOL_LIMIT, type LoopRequest } from '../../packages/llm-providers/src/chatLoop';
import { AiError, type ChatMessage, type FetchLike } from '../../packages/llm-providers/src/providers';
import { sendChat } from './send';
import type { EnabledTool } from '../../packages/llm-providers/src/tools';
import { TOOLS_DOMAIN } from './toolsDomain';

const CHAT = AI_PROVIDERS.venice.endpoints.chat;
const SERVER = 'https://transit.foondy.uk/mcp';
const GEOCODE: EnabledTool = { server: SERVER, token: '', spec: { name: 'geocode', description: 'Find a place', parameters: { type: 'object', properties: { query: { type: 'string' } } } } };
const DONE = 'data: [DONE]\n\n';
const piece = (content: string) => `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] })}\n\n`;
/** One reply that asks for `count` tool calls at once. */
const asks = (count: number) => [
  ...Array.from({ length: count }, (_, index) => `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index, id: `call_${index}`, type: 'function', function: { name: 'geocode', arguments: '{"query":"x"}' } }] }, finish_reason: null }] })}\n\n`),
  `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`,
  DONE,
];
const QUESTION: ChatMessage = { role: 'user', content: 'איפה התחנה?' };

function world(replies: string[][]) {
  const server = mcpServer((body) => jsonRpc(body.id, { content: [{ type: 'text', text: 'Haifa' }] }));
  const chats: Record<string, unknown>[] = [];
  const fetch: FetchLike = (url, init) => {
    if (url === CHAT) {
      chats.push(JSON.parse(init.body as string) as Record<string, unknown>);
      return Promise.resolve(new Response((replies[chats.length - 1] ?? [piece('?'), DONE]).join(''), { status: 200 }));
    }
    return server.fetch(url, init);
  };
  const toolCalls = () => server.seen.filter((s) => s.body.method === 'tools/call').length;
  return { fetch, chats, toolCalls };
}

function loop(fetch: FetchLike, extra: Partial<LoopRequest> = {}): LoopRequest {
  const tools = extra.tools ?? [];
  return {
    signal: new AbortController().signal,
    provider: 'venice',
    model: 'chat-model',
    apiKey: 'sk-test',
    messages: [QUESTION],
    tools,
    systemPrompt: 'Be kind.',
    writtenFor: { searching: false, withFile: false, withTools: tools.length > 0, e2ee: false },
    budget: DEFAULT_BUDGET,
    toolsDomain: TOOLS_DOMAIN,
    onDelta: () => undefined,
    fetch,
    ...extra,
  };
}

async function failure(promise: Promise<unknown>): Promise<AiError> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(AiError);
  return err as AiError;
}

describe('the budget', () => {
  it('by default is exactly what the loop itself can ask: 6 model requests and 16 tool calls, with 4,000 characters of arguments', () => {
    expect(DEFAULT_BUDGET).toEqual({ modelRequests: MAX_TOOL_ROUNDS + 2, toolCalls: MAX_TOOL_ROUNDS * MAX_TOOL_CALLS_PER_ROUND, toolArgumentChars: MAX_TOOL_ARGUMENTS_PER_ANSWER });
    expect(DEFAULT_BUDGET).toEqual({ modelRequests: 6, toolCalls: 16, toolArgumentChars: 4_000 });
  });

  it('lets the loop run to its own limit, every tool of every round called, without cutting the answer', async () => {
    const w = world([...Array.from({ length: MAX_TOOL_ROUNDS + 1 }, () => asks(MAX_TOOL_CALLS_PER_ROUND)), [piece('סוף'), DONE]]);
    const answer = await runChat(loop(w.fetch, { tools: [GEOCODE] }));
    expect(answer.text).toBe('סוף');
    expect(w.chats).toHaveLength(MAX_TOOL_ROUNDS + 2);
    expect(w.toolCalls()).toBe(MAX_TOOL_ROUNDS * MAX_TOOL_CALLS_PER_ROUND);
  });

  it('ends the answer before a model request over the budget is sent', async () => {
    const w = world([asks(1), asks(1), [piece('סוף'), DONE]]);
    const err = await failure(runChat(loop(w.fetch, { tools: [GEOCODE], budget: { ...DEFAULT_BUDGET, modelRequests: 2 } })));
    expect(err.reason).toBe('bad-request');
    expect(w.chats).toHaveLength(2);
  });

  it('answers a tool call over the budget with the limit line, and calls no tool for it', async () => {
    const w = world([asks(3), [piece('סוף'), DONE]]);
    const answer = await runChat(loop(w.fetch, { tools: [GEOCODE], budget: { ...DEFAULT_BUDGET, toolCalls: 2 } }));
    expect(w.toolCalls()).toBe(2);
    expect(answer.toolTurns?.filter((turn) => turn.role === 'tool').map((turn) => turn.content)).toEqual(['Haifa', 'Haifa', TOOL_LIMIT]);
  });

  it('sends no more argument text than the answer may, over all its rounds', async () => {
    // Each call's arguments are {"query":"x"}, 13 characters: two fit in 30, in whichever round.
    const w = world([asks(1), asks(3), [piece('סוף'), DONE]]);
    const answer = await runChat(loop(w.fetch, { tools: [GEOCODE], budget: { ...DEFAULT_BUDGET, toolArgumentChars: 30 } }));
    expect(w.toolCalls()).toBe(2);
    expect(answer.text).toBe('סוף');
    expect(answer.toolTurns?.filter((turn) => turn.role === 'tool').map((turn) => turn.content)).toEqual(['Haifa', 'Haifa', TOOL_LIMIT, TOOL_LIMIT]);
    expect(answer.toolProblems).toEqual(Array(2).fill('geocode: more text than one answer may send to tools'));
  });
});

describe('the instructions and the request', () => {
  it('refuses a call whose instructions were written for another shape, and sends nothing', async () => {
    const shapes = [
      { searching: true, withFile: false, withTools: false, e2ee: false },
      { searching: false, withFile: true, withTools: false, e2ee: false },
      { searching: false, withFile: false, withTools: true, e2ee: false },
      { searching: false, withFile: false, withTools: false, e2ee: true },
    ];
    for (const writtenFor of shapes) {
      const w = world([]);
      expect((await failure(runChat(loop(w.fetch, { writtenFor })))).reason).toBe('bad-request');
      expect(w.chats).toHaveLength(0);
    }
  });

  it('a tools call with no usable tools domain sends nothing, and one without tools needs none', async () => {
    for (const toolsDomain of ['', 'uk', '127.0.0.1', '*.foondy.uk']) {
      const w = world([asks(1)]);
      expect((await failure(runChat(loop(w.fetch, { tools: [GEOCODE], toolsDomain })))).reason).toBe('bad-request');
      expect(w.chats).toHaveLength(0);
      expect(w.toolCalls()).toBe(0);
    }
    const plain = world([[piece('hi'), DONE]]);
    expect((await runChat(loop(plain.fetch, { toolsDomain: '' }))).text).toBe('hi');
  });

  it('calls no tool server outside the domain the call names', async () => {
    const w = world([asks(1), [piece('done'), DONE]]);
    const answer = await runChat(loop(w.fetch, { tools: [GEOCODE], toolsDomain: 'example.org' }));
    expect(w.toolCalls()).toBe(0);
    expect(answer.toolProblems?.length).toBe(1);
  });

  it('a search through sendChat carries no memory notes and is not marked as using them, in her use and a parent’s', async () => {
    for (const webSearch of [true, 'auto'] as const) {
      for (const kidUse of [true, false]) {
        const w = world([[piece('תשובה'), DONE]]);
        let marked = 0;
        await sendChat({ signal: new AbortController().signal, provider: 'venice', model: 'chat-model', systemPrompt: '', kidUse, kidMemory: ['She likes cats.'], parentMemory: ['I use Obsidian.'], messages: [QUESTION], apiKey: 'sk-test', webSearch, onDelta: () => undefined, onMemory: () => marked++, fetch: w.fetch });
        const sent = JSON.stringify(w.chats[0]);
        expect(sent).not.toContain('<memory>');
        expect(sent).not.toContain('cats');
        expect(sent).not.toContain('Obsidian');
        expect(marked).toBe(0);
      }
    }
  });

  it('works out a shape the same way however often it is asked', () => {
    const ask = { provider: 'venice' as const, messages: [QUESTION], webSearch: 'auto' as const, tools: [GEOCODE], e2ee: true };
    expect(shapeCall(ask)).toEqual(shapeCall(ask));
    expect(shapeCall(ask)).toMatchObject({ searching: true, webSearchAuto: true, withTools: false, e2ee: false, tools: [] });
  });
});

describe('the whole answer’s clock', () => {
  /** A provider that sends a piece of text every few milliseconds and never ends, until the call is stopped. */
  const dripping: FetchLike = (_url, init) => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const bytes = new TextEncoder();
        timer = setInterval(() => controller.enqueue(bytes.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: 'a' } }] })}\n\n`)), 5);
        init.signal?.addEventListener('abort', () => {
          clearInterval(timer);
          controller.error(new DOMException('stopped', 'AbortError'));
        });
      },
      cancel() {
        clearInterval(timer);
      },
    });
    return Promise.resolve(new Response(body, { status: 200 }));
  };

  it('is ten minutes unless the caller says otherwise', () => {
    expect(CHAT_TOTAL_TIMEOUT_MS).toBe(600_000);
  });

  it('ends an answer that drips text for ever as a timeout, keeping what came, although its idle clocks never run out', async () => {
    let text = '';
    const err = await failure(runChat(loop(dripping, { totalTimeoutMs: 120, idleTimeoutMs: 10_000, noTextTimeoutMs: 10_000, onDelta: (piece) => (text += piece) })));
    expect(err.reason).toBe('timeout');
    expect(text.length).toBeGreaterThan(0);
  });

  it('ends an answer whose tool never answers as a timeout too', async () => {
    const server: FetchLike = (url, init) =>
      url === CHAT
        ? Promise.resolve(new Response(asks(1).join(''), { status: 200 }))
        : new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError'))));
    const err = await failure(runChat(loop(server, { tools: [GEOCODE], totalTimeoutMs: 100, toolTimeoutMs: 10_000 })));
    expect(err.reason).toBe('timeout');
  });

  it('a stop that came first sends nothing, and a stop during the answer is a stop, not a timeout', async () => {
    const w = world([]);
    const stopped = new AbortController();
    stopped.abort();
    expect((await failure(runChat(loop(w.fetch, { signal: stopped.signal })))).reason).toBe('cancelled');
    expect(w.chats).toHaveLength(0);
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 30);
    expect((await failure(runChat(loop(dripping, { signal: stop.signal, totalTimeoutMs: 10_000 })))).reason).toBe('cancelled');
  });

  it('a stop and the clock at the same moment is a stop', async () => {
    // A provider slow to notice the stop: it fails only at 60 ms, so the clock (at 30 ms) runs out
    // after her stop (at 10 ms) and before the stop reached the end of the answer.
    const slow: FetchLike = () => new Promise((_resolve, reject) => setTimeout(() => reject(new Error('gone')), 60));
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 10);
    expect((await failure(runChat(loop(slow, { signal: stop.signal, totalTimeoutMs: 30 })))).reason).toBe('cancelled');
    // Without her stop the same call is a timeout.
    expect((await failure(runChat(loop(slow, { totalTimeoutMs: 30 })))).reason).toBe('timeout');
  });

  it('leaves no timer and no listener behind, whether the answer came or failed', async () => {
    vi.useFakeTimers();
    try {
      for (const fetch of [world([[piece('hi'), DONE]]).fetch, () => Promise.resolve(new Response('no', { status: 500 }))]) {
        const controller = new AbortController();
        const added = vi.spyOn(controller.signal, 'addEventListener');
        const removed = vi.spyOn(controller.signal, 'removeEventListener');
        await runChat(loop(fetch as FetchLike, { signal: controller.signal })).catch(() => undefined);
        expect(added).toHaveBeenCalled();
        for (const [type, handler] of added.mock.calls) expect(removed).toHaveBeenCalledWith(type, handler);
        expect(vi.getTimerCount()).toBe(0);
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
