import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { AiError, type ChatResult } from '../ai/providers';
import type { ChatRequest } from '../ai/send';
import type { ParentPick } from '../core/chat';
import { INCOGNITO_MESSAGE, NOT_SAVED_MESSAGE } from '../core/kidMessages';
import type { LastPicks } from '../storage/lastPicks';
import type { Settings } from '../storage/settings';
import { fakeParent } from '../test/fakeParent';
import { memoryStore } from '../test/memoryStore';
import { App } from './App';
import { useChat, type Services } from './useChat';

/*
 * A parent's incognito chat: a parent's own chat that is never written to the phone, so it is in
 * no list of chats and no backup, and is gone once it leaves the screen.
 */

const PICK: ParentPick = { provider: 'venice', model: 'glm', search: 'off' };

type Send = (request: ChatRequest) => Promise<ChatResult>;

const answersNow: Send = async (request) => {
  request.onDelta('answer');
  return { text: 'answer', finishReason: 'stop' };
};

/** Writes half an answer and keeps the call open until it is stopped. */
const hangs: Send = (request) =>
  new Promise((_, reject) => {
    request.onDelta('half');
    request.signal?.addEventListener('abort', () => reject(new AiError('cancelled')));
  });

function setUp(parentUse: boolean, send: Send = answersNow, saved: LastPicks = {}) {
  const store = memoryStore();
  const last = { picks: saved, saves: 0 };
  let id = 0;
  const settings = {
    provider: 'venice',
    models: { chat: 'chat-model', search: '', math: 'chat-model', draw: '', tools: '' },
    systemPrompt: '',
    childName: '',
    dailyLimit: null,
    ...(parentUse ? { parentUse: true } : {}),
  } as Settings;
  const services: Services = {
    store,
    loadSettings: () => settings,
    loadApiKey: () => 'sk-test',
    sendChat: send,
    prepareAttachment: () => Promise.reject(new Error('no files here')),
    generateImage: () => Promise.reject(new Error('no drawing here')),
    sentToday: () => 0,
    countMessage: () => true,
    now: () => 1_700_000_000_000 + id,
    newId: () => `id-${++id}`,
    copyText: async () => undefined,
    loadLastPicks: () => last.picks,
    saveLastPicks: (picks) => {
      last.picks = picks;
      last.saves += 1;
    },
  };
  return { services, store, last };
}

function hookFor(parentUse: boolean, send: Send = answersNow, saved: LastPicks = {}) {
  const phone = setUp(parentUse, send, saved);
  const hook = renderHook(() => useChat(phone.services));
  return { ...phone, hook };
}

type Hook = ReturnType<typeof hookFor>['hook'];

async function sendNow(hook: Hook, text: string) {
  act(() => {
    expect(hook.result.current.send(text)).toBe(true);
  });
  await waitFor(() => expect(hook.result.current.writing).toBe(false));
}

/** Lets everything already started settle, to show that nothing more happens. */
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));

afterEach(() => {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
});

describe("a parent's incognito chat", () => {
  it('is never offered in her use', () => {
    const { hook } = hookFor(false);
    let started = true;
    act(() => {
      started = hook.result.current.startIncognitoChat();
    });
    expect(started).toBe(false);
    expect(hook.result.current.incognito).toBe(false);
    expect(hook.result.current.chat).not.toHaveProperty('incognito');
  });

  it("is a parent's own chat that answers like any other and is never written to the phone", async () => {
    const { hook, store } = hookFor(true);
    act(() => {
      expect(hook.result.current.startIncognitoChat()).toBe(true);
    });
    expect(hook.result.current.chat).toMatchObject({ parentUse: true, incognito: true, messages: [] });
    expect(hook.result.current.incognito).toBe(true);
    expect(hook.result.current.notSaved).toBe(true);
    await sendNow(hook, 'a grown-up question');
    expect(hook.result.current.chat.messages.map((m) => m.text)).toEqual(['a grown-up question', 'answer']);
    await settle();
    expect(store.chats.size).toBe(0);
    expect(await hook.result.current.listChats()).toEqual([]);
  });

  it('does not save half an answer when the app leaves the screen', async () => {
    const { hook, store } = hookFor(true, hangs);
    act(() => void hook.result.current.startIncognitoChat());
    act(() => {
      expect(hook.result.current.send('a long question')).toBe(true);
    });
    await waitFor(() => expect(hook.result.current.chat.messages.at(-1)?.text).toBe('half'));
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await settle();
    expect(store.chats.size).toBe(0);
    act(() => hook.result.current.stop());
    await waitFor(() => expect(hook.result.current.writing).toBe(false));
    expect(store.chats.size).toBe(0);
  });

  it('starts with the last picks, and a pick made in it is not kept as a last pick', async () => {
    const { hook, last, store } = hookFor(true, answersNow, { pick: PICK });
    act(() => void hook.result.current.startIncognitoChat());
    expect(hook.result.current.chat.pick).toEqual(PICK);
    await sendNow(hook, 'hi');
    const other: ParentPick = { provider: 'venice', model: 'qwen', search: 'on' };
    act(() => {
      expect(hook.result.current.setPick(other)).toBe(true);
    });
    expect(hook.result.current.chat.pick).toEqual(other);
    expect(last.saves).toBe(0);
    expect(last.picks).toEqual({ pick: PICK });
    await settle();
    expect(store.chats.size).toBe(0);
  });

  it('is gone once a new chat starts, and the new chat is kept as usual', async () => {
    const { hook, store } = hookFor(true);
    act(() => void hook.result.current.startIncognitoChat());
    await sendNow(hook, 'not kept');
    act(() => hook.result.current.startNewChat());
    expect(hook.result.current.incognito).toBe(false);
    expect(hook.result.current.chat.messages).toEqual([]);
    await sendNow(hook, 'kept');
    await waitFor(() => expect(store.chats.size).toBe(1));
    expect([...store.chats.values()][0]).not.toHaveProperty('incognito');
    expect([...store.chats.values()][0].messages[0].text).toBe('kept');
  });
});

describe('the incognito button on the chat screen', () => {
  async function say(text: string) {
    await userEvent.type(screen.getByLabelText('הודעה'), text);
    await userEvent.click(screen.getByRole('button', { name: 'שליחה' }));
  }

  it('is not there in her use', () => {
    const { services } = setUp(false);
    render(<App services={services} parent={fakeParent().parent} />);
    expect(screen.queryByRole('button', { name: 'שיחה בסתר' })).not.toBeInTheDocument();
  });

  it('starts an incognito chat that says so, and is left out of the list of chats', async () => {
    const { services, store } = setUp(true);
    render(<App services={services} parent={fakeParent().parent} />);
    const button = screen.getByRole('button', { name: 'שיחה בסתר' });
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText(INCOGNITO_MESSAGE)).not.toBeInTheDocument();

    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(INCOGNITO_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByText('השיחות נשמרות רק באייפון הזה')).not.toBeInTheDocument();

    await say('a secret question');
    expect(await screen.findByText('answer')).toBeInTheDocument();
    // An incognito chat is not a failed save.
    expect(screen.queryByText(NOT_SAVED_MESSAGE)).not.toBeInTheDocument();
    await settle();
    expect(store.chats.size).toBe(0);

    await userEvent.click(screen.getByRole('button', { name: 'השיחות שלי' }));
    const list = within(await screen.findByRole('dialog', { name: 'השיחות שלי' }));
    expect(list.queryByText('a secret question')).not.toBeInTheDocument();
  });

  it('pressed again, leaves the incognito chat for a new ordinary one', async () => {
    const { services } = setUp(true);
    render(<App services={services} parent={fakeParent().parent} />);
    const button = screen.getByRole('button', { name: 'שיחה בסתר' });
    await userEvent.click(button);
    await say('gone soon');
    expect(await screen.findByText('answer')).toBeInTheDocument();
    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText(INCOGNITO_MESSAGE)).not.toBeInTheDocument();
    expect(screen.queryByText('gone soon')).not.toBeInTheDocument();
  });
});
