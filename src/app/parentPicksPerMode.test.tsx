import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AiProviderId } from '../../packages/llm-providers/src/catalog';
import type { ChatResult } from '../../packages/llm-providers/src/providers';
import type { ChatRequest, ImageRequest } from '../ai/send';
import type { DrawPick, ParentPick, ToolsPick } from '../core/chat';
import type { LastPicks } from '../storage/lastPicks';
import type { Settings } from '../storage/settings';
import { memoryStore } from '../test/memoryStore';
import { useChat, type Services } from './useChat';

/*
 * A parent's picks of model per mode: text, drawing and tools each have a pick of their own, and a
 * new parent's own chat starts with the last picks.
 */

const KEYS: Record<AiProviderId, string> = { venice: 'sk-venice', payperq: 'sk-ppq' };
const TEXT: ParentPick = { provider: 'payperq', model: 'private/deepseek', search: 'on' };
const TOOLS: ToolsPick = { provider: 'venice', model: 'qwen-tools', functionCalling: true };
const DRAW: DrawPick = { provider: 'venice', model: 'flux-dev' };
const geocode = { name: 'geocode', description: 'Finds a place', parameters: { type: 'object', properties: { q: { type: 'string' } } } };

function setUp(parentUse: boolean, saved: LastPicks = {}) {
  const chats: ChatRequest[] = [];
  const pictures: ImageRequest[] = [];
  const last = { picks: saved };
  let id = 0;
  const state = {
    settings: {
      provider: 'venice',
      // Nothing set up in the parent area for drawing or tools.
      models: { chat: 'chat-model', search: '', math: '', draw: '', tools: '' },
      systemPrompt: '',
      childName: '',
      dailyLimit: null,
      toolServers: [{ url: 'https://transit.foondy.uk/mcp', token: 'tok', tools: [geocode], on: ['geocode'] }],
      ...(parentUse ? { parentUse: true } : {}),
    } as Settings,
  };
  const services: Services = {
    store: memoryStore(),
    loadSettings: () => state.settings,
    loadApiKey: (provider) => KEYS[provider],
    sendChat: (request) => {
      chats.push(request);
      request.onDelta('answer');
      return Promise.resolve<ChatResult>({ text: 'answer', finishReason: 'stop' });
    },
    prepareAttachment: () => Promise.reject(new Error('no files here')),
    generateImage: (request) => {
      pictures.push(request);
      return Promise.resolve({ type: 'image/png', bytes: new Uint8Array([1, 2, 3]).buffer });
    },
    sentToday: () => 0,
    countMessage: () => true,
    now: () => 1_700_000_000_000 + id,
    newId: () => `id-${++id}`,
    copyText: async () => undefined,
    loadLastPicks: () => last.picks,
    saveLastPicks: (picks) => {
      last.picks = picks;
    },
  };
  const hook = renderHook(() => useChat(services));
  return { hook, chats, pictures, last, state };
}

type Hook = ReturnType<typeof setUp>['hook'];

async function sendIn(hook: Hook, mode: 'chat' | 'draw' | 'tools', text: string) {
  act(() => hook.result.current.setMode(mode));
  act(() => {
    expect(hook.result.current.send(text)).toBe(true);
  });
  await waitFor(() => expect(hook.result.current.writing).toBe(false));
}

describe("a parent's picks of model per mode", () => {
  it('draws with the drawing pick, even with no drawing model in the parent area, and the picture request carries only the prompt', async () => {
    const { hook, pictures } = setUp(true);
    let done = false;
    act(() => {
      done = hook.result.current.setDrawPick(DRAW);
    });
    expect(done).toBe(true);
    expect(hook.result.current.chat.drawPick).toEqual(DRAW);
    await sendIn(hook, 'draw', 'a red kite');
    expect(pictures).toHaveLength(1);
    expect(pictures[0]).toMatchObject({ provider: 'venice', model: 'flux-dev', prompt: 'a red kite', apiKey: 'sk-venice' });
  });

  it('refuses a drawing pick from a provider whose pictures cannot be checked', () => {
    const { hook } = setUp(true);
    let done = true;
    act(() => {
      done = hook.result.current.setDrawPick({ provider: 'payperq', model: 'flux-dev' });
    });
    expect(done).toBe(false);
    expect(hook.result.current.chat).not.toHaveProperty('drawPick');
  });

  it('answers the tools mode with the tools pick, without search, with the tools turned on in the parent area', async () => {
    const { hook, chats } = setUp(true);
    act(() => void hook.result.current.setPick(TEXT));
    act(() => void hook.result.current.setToolsPick(TOOLS));
    await sendIn(hook, 'tools', 'where is the station?');
    expect(chats).toHaveLength(1);
    expect(chats[0]).toMatchObject({ provider: 'venice', model: 'qwen-tools', apiKey: 'sk-venice', webSearch: false });
    expect(chats[0].tools).toEqual([{ server: 'https://transit.foondy.uk/mcp', token: 'tok', spec: geocode }]);
    expect(chats[0].e2ee).toBeUndefined();
    // Chat still goes with the text pick.
    await sendIn(hook, 'chat', 'thanks');
    expect(chats[1]).toMatchObject({ provider: 'payperq', model: 'private/deepseek', webSearch: true });
  });

  it('never takes the text pick for the tools mode, and refuses a tools pick that cannot call tools', () => {
    const { hook, chats } = setUp(true);
    act(() => void hook.result.current.setPick(TEXT));
    act(() => hook.result.current.setMode('tools'));
    // No tools model in the parent area, and no tools pick: nothing to send with.
    act(() => {
      expect(hook.result.current.send('where?')).toBe(false);
    });
    expect(chats).toHaveLength(0);
    let done = true;
    act(() => {
      done = hook.result.current.setToolsPick({ ...TOOLS, functionCalling: undefined } as unknown as ToolsPick);
    });
    expect(done).toBe(false);
    expect(hook.result.current.chat).not.toHaveProperty('toolsPick');
  });

  it('keeps each pick as the last one for its modes, and a new parent chat starts with them', () => {
    const { hook, last } = setUp(true, { drawPick: DRAW });
    act(() => void hook.result.current.setPick(TEXT));
    // The drawing pick that was remembered stays: only the text pick changed.
    expect(last.picks).toEqual({ pick: TEXT, drawPick: DRAW });
    act(() => void hook.result.current.setToolsPick(TOOLS));
    expect(last.picks).toEqual({ pick: TEXT, drawPick: DRAW, toolsPick: TOOLS });
    act(() => hook.result.current.startNewChat());
    expect(hook.result.current.chat).toMatchObject({ parentUse: true, pick: TEXT, drawPick: DRAW, toolsPick: TOOLS });
    // Going back to the parent area's models is remembered too.
    act(() => void hook.result.current.setDrawPick(null));
    expect(last.picks).toEqual({ pick: TEXT, drawPick: undefined, toolsPick: TOOLS });
    act(() => hook.result.current.startNewChat());
    expect(hook.result.current.chat.pick).toEqual(TEXT);
    expect(hook.result.current.chat).not.toHaveProperty('drawPick');
  });

  it('starts the first chat with the last picks too', () => {
    const { hook } = setUp(true, { pick: TEXT, drawPick: DRAW });
    expect(hook.result.current.chat).toMatchObject({ parentUse: true, pick: TEXT, drawPick: DRAW });
  });

  it('never starts one of her chats with a pick, and she can set none', async () => {
    const { hook, chats, pictures } = setUp(false, { pick: TEXT, drawPick: DRAW, toolsPick: TOOLS });
    expect(hook.result.current.chat).not.toHaveProperty('pick');
    expect(hook.result.current.chat).not.toHaveProperty('drawPick');
    expect(hook.result.current.chat).not.toHaveProperty('toolsPick');
    let done = true;
    act(() => {
      done = hook.result.current.setDrawPick(DRAW);
    });
    expect(done).toBe(false);
    act(() => hook.result.current.startNewChat());
    expect(hook.result.current.chat).not.toHaveProperty('pick');
    // Her chat goes with the parent area's model.
    await sendIn(hook, 'chat', 'hi');
    expect(chats[0]).toMatchObject({ provider: 'venice', model: 'chat-model' });
    expect(pictures).toHaveLength(0);
  });
});
