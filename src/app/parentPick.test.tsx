import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { AiProviderId } from '../../packages/llm-providers/src/catalog';
import { AiError, type AiErrorReason, type ChatResult } from '../../packages/llm-providers/src/providers';
import type { ChatRequest } from '../ai/send';
import type { Source } from '../../packages/llm-providers/src/sources';
import type { Attachment } from '../core/attachment';
import type { ParentPick } from '../core/chat';
import type { Settings } from '../storage/settings';
import { memoryStore } from '../test/memoryStore';
import { useChat, type Services } from './useChat';

/*
 * A parent's pick of model, as the chat uses it: every call (send, "try again", the re-ask after
 * a cut answer) goes with the pick only in a parent's own use and a parent's own chat.
 */

const MODELS = { chat: 'chat-model', search: 'search-model', math: 'math-model', draw: '', tools: '' };
const KEYS: Record<AiProviderId, string> = { venice: 'sk-venice', payperq: 'sk-ppq' };
const PICK: ParentPick = { provider: 'payperq', model: 'private/deepseek', search: 'on' };
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 4, 2]);

/** One call to the provider, held open until the test ends it. */
interface Held {
  request: ChatRequest;
  finish: (sources?: Source[]) => void;
  fail: (reason: AiErrorReason) => void;
}

/**
 * The phone and the provider. Every answer is held until the test ends it; `settings` can be
 * changed meanwhile, as a parent can.
 */
function setUp(parentUse: boolean) {
  const calls: Held[] = [];
  const store = memoryStore();
  let id = 0;
  const state = { settings: { provider: 'venice', models: MODELS, systemPrompt: '', childName: '', dailyLimit: null, ...(parentUse ? { parentUse: true } : {}) } as Settings };
  const services: Services = {
    store,
    loadSettings: () => state.settings,
    loadApiKey: (provider) => KEYS[provider],
    sendChat: (request) =>
      new Promise<ChatResult>((resolve, reject) => {
        request.signal?.addEventListener('abort', () => reject(new AiError('cancelled')));
        calls.push({
          request,
          finish: (sources) => {
            request.onDelta('answer');
            resolve({ text: 'answer', finishReason: 'stop', ...(sources ? { sources } : {}) });
          },
          fail: (reason) => reject(new AiError(reason)),
        });
      }),
    prepareAttachment: () => Promise.reject(new Error('not used: files are handed to send')),
    generateImage: () => Promise.reject(new Error('no drawing in this test')),
    sentToday: () => 0,
    countMessage: () => true,
    now: () => 1_700_000_000_000 + id,
    newId: () => `id-${++id}`,
    copyText: async () => undefined,
  };
  const hook = renderHook(() => useChat(services));
  return { hook, calls, state, store };
}

type Hook = ReturnType<typeof setUp>['hook'];

function setPick(hook: Hook, pick: ParentPick | null): boolean {
  let done = false;
  act(() => {
    done = hook.result.current.setPick(pick);
  });
  return done;
}

/** Sends, and waits until the call is with the provider. */
async function send(hook: Hook, calls: Held[], text: string, attachments?: Attachment[]) {
  const before = calls.length;
  act(() => {
    expect(hook.result.current.send(text, attachments)).toBe(true);
  });
  await waitFor(() => expect(calls).toHaveLength(before + 1));
  return calls[before];
}

async function finish(hook: Hook, call: Held, sources?: Source[]) {
  await act(async () => call.finish(sources));
  await waitFor(() => expect(hook.result.current.writing).toBe(false));
}

function show(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
}

afterEach(() => {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
});

describe("a parent's pick of model, in the chat", () => {
  it('sends with the picked provider, its own key, the picked model and search, and labels the answer', async () => {
    const { hook, calls } = setUp(true);
    expect(setPick(hook, PICK)).toBe(true);
    expect(hook.result.current.chat.pick).toEqual(PICK);
    const call = await send(hook, calls, 'hello');
    expect(call.request).toMatchObject({ provider: 'payperq', model: 'private/deepseek', apiKey: 'sk-ppq', webSearch: true, kidUse: false });
    await finish(hook, call);
    expect(hook.result.current.chat.messages[1]).toMatchObject({ role: 'assistant', model: 'private/deepseek', provider: 'payperq' });
  });

  it("asks for zero data retention when the picked PayPerQ model is tagged zdr, and only then", async () => {
    const { hook, calls } = setUp(true);
    setPick(hook, { ...PICK, model: 'meta-llama/llama-3.3-70b', zdr: true });
    const tagged = await send(hook, calls, 'one');
    expect(tagged.request).toMatchObject({ provider: 'payperq', model: 'meta-llama/llama-3.3-70b', zdr: true });
    await finish(hook, tagged);
    setPick(hook, { ...PICK, model: 'meta-llama/llama-3.3-70b' });
    const plain = await send(hook, calls, 'two');
    expect(plain.request.zdr).toBeUndefined();
    await finish(hook, plain);
  });

  it("lets the model decide on Venice ('auto'), and never searches when the pick says off", async () => {
    const { hook, calls } = setUp(true);
    setPick(hook, { provider: 'venice', model: 'glm-flash', search: 'auto' });
    const first = await send(hook, calls, 'one');
    expect(first.request).toMatchObject({ provider: 'venice', model: 'glm-flash', apiKey: 'sk-venice', webSearch: 'auto' });
    await finish(hook, first);
    setPick(hook, { provider: 'venice', model: 'glm-flash', search: 'off' });
    const second = await send(hook, calls, 'two');
    expect(second.request.webSearch).toBe(false);
    await finish(hook, second);
  });

  it("keeps a search answer's sources in plain chat of a parent's own chat", async () => {
    const { hook, calls } = setUp(true);
    setPick(hook, PICK);
    const call = await send(hook, calls, 'who invented the phone?');
    await finish(hook, call, [{ url: 'https://example.com/' }]);
    expect(hook.result.current.chat.messages[1]).toMatchObject({ mode: 'chat', sources: [{ url: 'https://example.com/' }] });
  });

  it('sends a file to the picked model when it reads pictures, and then without search', async () => {
    const { hook, calls } = setUp(true);
    setPick(hook, { ...PICK, vision: true, maxImages: 2 });
    const picture: Attachment = { kind: 'image', bytes: JPEG.slice().buffer, name: '' };
    const call = await send(hook, calls, 'what is this?', [picture]);
    expect(call.request).toMatchObject({ provider: 'payperq', model: 'private/deepseek', webSearch: false });
    expect(call.request.messages.at(-1)?.files).toHaveLength(1);
    await finish(hook, call);
  });

  it("refuses a file when the picked model doesn't read pictures", () => {
    const { hook } = setUp(true);
    setPick(hook, PICK);
    const picture: Attachment = { kind: 'image', bytes: JPEG.slice().buffer, name: '' };
    act(() => {
      expect(hook.result.current.send('what is this?', [picture])).toBe(false);
    });
  });

  it('asks again with the pick as it is now ("try again")', async () => {
    const { hook, calls } = setUp(true);
    setPick(hook, PICK);
    await finish(hook, await send(hook, calls, 'hello'));
    setPick(hook, { provider: 'venice', model: 'glm-flash', search: 'off' });
    act(() => hook.result.current.retry());
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].request).toMatchObject({ provider: 'venice', model: 'glm-flash', apiKey: 'sk-venice', webSearch: false });
    await finish(hook, calls[1]);
  });

  it('asks again after a cut answer with the pick as it is then, and saves the chat with it', async () => {
    const { hook, calls, store } = setUp(true);
    setPick(hook, PICK);
    const first = await send(hook, calls, 'hello');
    // The app leaves the screen and the phone cuts the call; the re-ask waits for her return.
    show('hidden');
    await act(async () => first.fail('network'));
    await waitFor(() => expect(hook.result.current.writing).toBe(false));
    expect(calls).toHaveLength(1);
    // Meanwhile the parent picks another provider and model.
    const venice: ParentPick = { provider: 'venice', model: 'glm-flash', search: 'off' };
    expect(setPick(hook, venice)).toBe(true);
    show('visible');
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].request).toMatchObject({ provider: 'venice', model: 'glm-flash', apiKey: 'sk-venice', webSearch: false });
    await finish(hook, calls[1]);
    // The chat is saved with the pick the re-ask went with, never the one it started with.
    expect(store.chats.get(hook.result.current.chat.id)?.pick).toEqual(venice);
  });

  it('is read again at every call: once the app is in her use, a pick on the screen is ignored', async () => {
    const { hook, calls, state } = setUp(true);
    setPick(hook, PICK);
    // The phone is handed back to her before the screen was replaced.
    state.settings = { ...state.settings, parentUse: undefined };
    const call = await send(hook, calls, 'שלום');
    expect(call.request).toMatchObject({ provider: 'venice', model: 'chat-model', apiKey: 'sk-venice', webSearch: false });
    expect(call.request.kidUse).not.toBe(false);
    await finish(hook, call);
  });

  it("can't be set in her use, nor on one of her chats in a parent's own use", () => {
    const child = setUp(false);
    expect(setPick(child.hook, PICK)).toBe(false);
    expect(child.hook.result.current.chat).not.toHaveProperty('pick');
    // Her chat stays on the screen while the app is switched to a parent's own use.
    child.state.settings = { ...child.state.settings, parentUse: true };
    expect(setPick(child.hook, PICK)).toBe(false);
    expect(child.hook.result.current.chat).not.toHaveProperty('pick');
  });

  it("can't be set to a pick that may not be kept", () => {
    const { hook } = setUp(true);
    expect(setPick(hook, { provider: 'payperq', model: 'openrouter/auto', search: 'off' })).toBe(false);
    expect(hook.result.current.chat).not.toHaveProperty('pick');
  });

  it("is taken away with null: the parent area's model answers again", async () => {
    const { hook, calls } = setUp(true);
    setPick(hook, PICK);
    expect(setPick(hook, null)).toBe(true);
    expect(hook.result.current.chat).not.toHaveProperty('pick');
    const call = await send(hook, calls, 'hi');
    expect(call.request).toMatchObject({ provider: 'venice', model: 'chat-model', apiKey: 'sk-venice' });
    await finish(hook, call);
  });

  it('is saved with the first message of a new chat, and saved at once on a chat that is on the phone', async () => {
    const { hook, calls, store } = setUp(true);
    setPick(hook, PICK);
    const id = hook.result.current.chat.id;
    // Nothing is written for a chat with no message yet.
    expect(store.chats.has(id)).toBe(false);
    await finish(hook, await send(hook, calls, 'hello'));
    expect(store.chats.get(id)?.pick).toEqual(PICK);
    const venice: ParentPick = { provider: 'venice', model: 'glm-flash', search: 'auto' };
    setPick(hook, venice);
    await waitFor(() => expect(store.chats.get(id)?.pick).toEqual(venice));
  });

  it('is not changed while an answer is being written, so its end is saved with the pick it started with', async () => {
    const { hook, calls } = setUp(true);
    setPick(hook, PICK);
    const call = await send(hook, calls, 'wait');
    expect(hook.result.current.writing).toBe(true);
    expect(setPick(hook, null)).toBe(false);
    expect(hook.result.current.chat.pick).toEqual(PICK);
    await finish(hook, call);
  });
});
