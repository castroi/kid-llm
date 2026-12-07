import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AiProviderId } from '../ai/catalog';
import type { ChatRequest } from '../ai/send';
import type { ParentPick } from '../core/chat';
import type { Settings } from '../storage/settings';
import { useChat, type Services } from './useChat';

const MODELS = { chat: 'chat-model', search: 'search-model', math: 'math-model', draw: '', tools: '' };
const KEYS: Record<AiProviderId, string> = { venice: 'sk-venice', payperq: 'sk-ppq' };

/** `hold`: the answer waits for it before it ends. */
function setUp(parentUse: boolean, hold?: () => Promise<void>) {
  const requests: ChatRequest[] = [];
  let id = 0;
  const state = { settings: { provider: 'venice', models: MODELS, systemPrompt: '', childName: '', dailyLimit: null, ...(parentUse ? { parentUse: true } : {}) } as Settings };
  const services: Services = {
    store: null,
    loadSettings: () => state.settings,
    loadApiKey: (provider) => KEYS[provider],
    sendChat: async (request) => {
      requests.push(request);
      request.onDelta('answer');
      if (hold) await hold();
      return { text: 'answer', finishReason: 'stop' };
    },
    prepareAttachment: () => Promise.reject(new Error('no files in this test')),
    generateImage: () => Promise.reject(new Error('no drawing in this test')),
    sentToday: () => 0,
    countMessage: () => true,
    now: () => 1_700_000_000_000 + id,
    newId: () => `id-${++id}`,
    copyText: async () => undefined,
  };
  const hook = renderHook(() => useChat(services));
  return { hook, requests, state };
}

const PICK: ParentPick = { provider: 'payperq', model: 'private/deepseek', search: 'on' };

async function send(hook: ReturnType<typeof setUp>['hook'], text: string) {
  act(() => {
    expect(hook.result.current.send(text)).toBe(true);
  });
  await waitFor(() => expect(hook.result.current.writing).toBe(false));
}

describe("a parent's pick of model, in the chat", () => {
  it("sends with the picked provider, its own key, the picked model and search, and labels the answer", async () => {
    const { hook, requests } = setUp(true);
    act(() => {
      expect(hook.result.current.setPick(PICK)).toBe(true);
    });
    expect(hook.result.current.chat.pick).toEqual(PICK);
    await send(hook, 'hello');
    expect(requests[0]).toMatchObject({ provider: 'payperq', model: 'private/deepseek', apiKey: 'sk-ppq', webSearch: true, kidUse: false });
    expect(hook.result.current.chat.messages[1]).toMatchObject({ role: 'assistant', model: 'private/deepseek', provider: 'payperq' });
  });

  it("lets the model decide on Venice ('auto'), and never searches when the pick says off", async () => {
    const { hook, requests } = setUp(true);
    act(() => {
      hook.result.current.setPick({ provider: 'venice', model: 'glm-flash', search: 'auto' });
    });
    await send(hook, 'one');
    expect(requests[0]).toMatchObject({ provider: 'venice', model: 'glm-flash', apiKey: 'sk-venice', webSearch: 'auto' });
    act(() => {
      hook.result.current.setPick({ provider: 'venice', model: 'glm-flash', search: 'off' });
    });
    await send(hook, 'two');
    expect(requests[1].webSearch).toBe(false);
  });

  it('is read again at every call: once the app is in her use, a pick on the screen is ignored', async () => {
    const { hook, requests, state } = setUp(true);
    act(() => {
      hook.result.current.setPick(PICK);
    });
    // The phone is handed back to her before the screen was replaced.
    state.settings = { ...state.settings, parentUse: undefined };
    await send(hook, 'שלום');
    expect(requests[0]).toMatchObject({ provider: 'venice', model: 'chat-model', apiKey: 'sk-venice', webSearch: false });
    expect(requests[0].kidUse).not.toBe(false);
  });

  it("can't be set in her use, on one of her chats, while an answer is written, or with a pick that may not be kept", () => {
    const child = setUp(false);
    act(() => {
      expect(child.hook.result.current.setPick(PICK)).toBe(false);
    });
    expect(child.hook.result.current.chat).not.toHaveProperty('pick');

    const parent = setUp(true);
    act(() => {
      expect(parent.hook.result.current.setPick({ provider: 'payperq', model: 'openrouter/auto', search: 'off' })).toBe(false);
    });
    expect(parent.hook.result.current.chat).not.toHaveProperty('pick');
  });

  it('is taken away with null: the parent area\'s model answers again', async () => {
    const { hook, requests } = setUp(true);
    act(() => {
      hook.result.current.setPick(PICK);
    });
    act(() => {
      expect(hook.result.current.setPick(null)).toBe(true);
    });
    expect(hook.result.current.chat).not.toHaveProperty('pick');
    await send(hook, 'hi');
    expect(requests[0]).toMatchObject({ provider: 'venice', model: 'chat-model', apiKey: 'sk-venice' });
  });

  it('is not changed while an answer is being written, so its end is saved with the pick it started with', async () => {
    let finish: () => void = () => undefined;
    const { hook } = setUp(true, () => new Promise<void>((resolve) => (finish = resolve)));
    act(() => {
      hook.result.current.setPick(PICK);
    });
    act(() => {
      hook.result.current.send('wait');
    });
    await waitFor(() => expect(hook.result.current.writing).toBe(true));
    act(() => {
      expect(hook.result.current.setPick(null)).toBe(false);
    });
    expect(hook.result.current.chat.pick).toEqual(PICK);
    finish();
    await waitFor(() => expect(hook.result.current.writing).toBe(false));
  });
});
