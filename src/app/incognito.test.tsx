import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { AiError, type ChatResult } from '../ai/providers';
import type { ChatRequest } from '../ai/send';
import type { Chat, DrawPick, ParentPick, ToolsPick } from '../core/chat';
import { INCOGNITO_ENDED_MESSAGE, INCOGNITO_MESSAGE, INCOGNITO_STARTED_MESSAGE, NOT_SAVED_MESSAGE, UPDATE_MESSAGE } from '../core/kidMessages';
import type { LastPicks } from '../storage/lastPicks';
import type { Settings } from '../storage/settings';
import { fakeParent } from '../test/fakeParent';
import { memoryStore } from '../test/memoryStore';
import { App } from './App';
import { useChat, type Services } from './useChat';
import type { UpdateServices } from './useUpdateCheck';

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

function setUp(parentUse: boolean, send: Send = answersNow, saved: LastPicks = {}, initial: Chat[] = []) {
  const store = memoryStore(initial);
  // Every chat the app asked the store to write, whether or not the store wrote it.
  const asked: Chat[] = [];
  for (const name of ['save', 'add', 'update'] as const) {
    const write = store[name].bind(store) as (chat: Chat) => Promise<unknown>;
    (store as unknown as Record<string, (chat: Chat) => Promise<unknown>>)[name] = (chat) => {
      asked.push(chat);
      return write(chat);
    };
  }
  const last = { picks: saved, saves: 0 };
  let id = 0;
  const hands = { settings: {
    provider: 'venice',
    models: { chat: 'chat-model', search: '', math: 'chat-model', draw: '', tools: '' },
    systemPrompt: '',
    childName: '',
    dailyLimit: null,
    ...(parentUse ? { parentUse: true } : {}),
  } as Settings };
  const services: Services = {
    store,
    loadSettings: () => hands.settings,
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
  return { services, store, last, asked, hands };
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
    const { hook, store, asked } = hookFor(true);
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
    expect(asked).toEqual([]);
    expect(await hook.result.current.listChats()).toEqual([]);
  });

  it('does not save half an answer when the app leaves the screen', async () => {
    const { hook, store, asked } = hookFor(true, hangs);
    act(() => void hook.result.current.startIncognitoChat());
    act(() => {
      expect(hook.result.current.send('a long question')).toBe(true);
    });
    await waitFor(() => expect(hook.result.current.chat.messages.at(-1)?.text).toBe('half'));
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await settle();
    // Not even asked: a store that holds a chat with the same id would otherwise be written over.
    expect(asked).toEqual([]);
    act(() => hook.result.current.stop());
    await waitFor(() => expect(hook.result.current.writing).toBe(false));
    await settle();
    expect(asked).toEqual([]);
    expect(store.chats.size).toBe(0);
  });

  it('starts with the last picks, and a pick made in it is not kept as a last pick', async () => {
    const { hook, last, asked } = hookFor(true, answersNow, { pick: PICK });
    act(() => void hook.result.current.startIncognitoChat());
    expect(hook.result.current.chat.pick).toEqual(PICK);
    await sendNow(hook, 'hi');
    const other: ParentPick = { provider: 'venice', model: 'qwen', search: 'on' };
    act(() => {
      expect(hook.result.current.setPick(other)).toBe(true);
    });
    expect(hook.result.current.chat.pick).toEqual(other);
    const draw: DrawPick = { provider: 'venice', model: 'flux-dev' };
    const tools: ToolsPick = { provider: 'venice', model: 'qwen-tools', functionCalling: true };
    act(() => {
      expect(hook.result.current.setDrawPick(draw)).toBe(true);
      expect(hook.result.current.setToolsPick(tools)).toBe(true);
    });
    expect(hook.result.current.chat).toMatchObject({ drawPick: draw, toolsPick: tools });
    expect(last.saves).toBe(0);
    expect(last.picks).toEqual({ pick: PICK });
    await settle();
    expect(asked).toEqual([]);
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
    expect(await screen.findByText('answer')).toBeInTheDocument();
  }

  function openApp(parentUse: boolean, initial: Chat[] = [], updates?: UpdateServices) {
    const phone = setUp(parentUse, answersNow, {}, initial);
    render(<App services={phone.services} parent={fakeParent().parent} updates={updates} />);
    return phone;
  }

  const incognitoButton = () => screen.getByRole('button', { name: 'שיחה בסתר' });
  const question = () => screen.queryByText(/למחוק את השיחה בסתר\?/);
  const announced = () => screen.getAllByRole('status').find((region) => region.classList.contains('visually-hidden'))?.textContent;
  /** VoiceOver's line is set a moment after the region is emptied. */
  const expectAnnounced = (text: string) => waitFor(() => expect(announced()).toBe(text));
  const savedChat: Chat = {
    id: 'kept',
    title: 'a kept chat',
    mode: 'chat',
    createdAt: 1,
    updatedAt: 2,
    parentUse: true,
    messages: [
      { id: 'kq', role: 'user', text: 'a kept chat', at: 1, mode: 'chat' },
      { id: 'ka', role: 'assistant', text: 'kept answer', at: 2, mode: 'chat' },
    ],
  };
  async function openFromList(name: RegExp) {
    await userEvent.click(screen.getByRole('button', { name: 'השיחות שלי' }));
    const list = within(await screen.findByRole('dialog', { name: 'השיחות שלי' }));
    await userEvent.click(await list.findByRole('button', { name }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'השיחות שלי' })).not.toBeInTheDocument());
  }

  it('is not there in her use', () => {
    openApp(false);
    expect(screen.queryByRole('button', { name: 'שיחה בסתר' })).not.toBeInTheDocument();
  });

  it('starts an incognito chat that says so, is announced, and is left out of the list of chats', async () => {
    const { asked } = openApp(true);
    expect(incognitoButton()).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText(INCOGNITO_MESSAGE)).not.toBeInTheDocument();

    await userEvent.click(incognitoButton());
    expect(incognitoButton()).toHaveAttribute('aria-pressed', 'true');
    await expectAnnounced(INCOGNITO_STARTED_MESSAGE);
    expect(screen.getByText(INCOGNITO_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByText('השיחות נשמרות רק באייפון הזה')).not.toBeInTheDocument();

    await say('a secret question');
    // An incognito chat is not a failed save.
    expect(screen.queryByText(NOT_SAVED_MESSAGE)).not.toBeInTheDocument();
    await settle();
    expect(asked).toEqual([]);

    await userEvent.click(screen.getByRole('button', { name: 'השיחות שלי' }));
    const list = within(await screen.findByRole('dialog', { name: 'השיחות שלי' }));
    expect(list.queryByText('a secret question')).not.toBeInTheDocument();
  });

  it('leaves an empty incognito chat at once', async () => {
    openApp(true);
    await userEvent.click(incognitoButton());
    await userEvent.click(incognitoButton());
    expect(question()).not.toBeInTheDocument();
    expect(incognitoButton()).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText(INCOGNITO_MESSAGE)).not.toBeInTheDocument();
    await expectAnnounced(INCOGNITO_ENDED_MESSAGE);
  });

  it('says so when an empty incognito chat is left by opening a saved chat', async () => {
    openApp(true, [savedChat]);
    await userEvent.click(incognitoButton());
    await expectAnnounced(INCOGNITO_STARTED_MESSAGE);
    await openFromList(/^a kept chat/);
    expect(question()).not.toBeInTheDocument();
    expect(await screen.findByText('kept answer')).toBeInTheDocument();
    await expectAnnounced(INCOGNITO_ENDED_MESSAGE);
  });

  it('asks before deleting an incognito chat with a message, and keeps it on "cancel"', async () => {
    openApp(true);
    await userEvent.click(incognitoButton());
    await say('gone soon');
    await userEvent.click(incognitoButton());
    expect(question()).toBeInTheDocument();
    expect(question()).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'ביטול' }));
    expect(question()).not.toBeInTheDocument();
    // Focus goes back to the button that asked.
    expect(incognitoButton()).toHaveFocus();
    expect(incognitoButton()).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByText('gone soon').length).toBeGreaterThan(0);

    // "New chat" asks too, and "yes" deletes it.
    await userEvent.click(screen.getByRole('button', { name: 'שיחה חדשה' }));
    expect(question()).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'כן, למחוק' }));
    expect(question()).not.toBeInTheDocument();
    expect(incognitoButton()).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText('gone soon')).not.toBeInTheDocument();
    await expectAnnounced(INCOGNITO_ENDED_MESSAGE);
  });

  it('closes the question on Escape, keeping the chat', async () => {
    openApp(true);
    await userEvent.click(incognitoButton());
    await say('still here');
    await userEvent.click(screen.getByRole('button', { name: 'שיחה חדשה' }));
    expect(screen.getByRole('group', { name: /למחוק את השיחה בסתר\?/ })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(question()).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'שיחה חדשה' })).toHaveFocus();
    expect(screen.getAllByText('still here').length).toBeGreaterThan(0);
  });

  it('keeps the incognito chat, and says why, when the saved chat is gone by "yes"', async () => {
    const { store } = openApp(true, [savedChat]);
    await userEvent.click(incognitoButton());
    await say('still mine');
    await openFromList(/^a kept chat/);
    await waitFor(() => expect(question()).toHaveFocus());
    store.chats.delete('kept');
    await userEvent.click(screen.getByRole('button', { name: 'כן, למחוק' }));
    expect(await screen.findByText('השיחה הזאת כבר לא באייפון.')).toBeInTheDocument();
    expect(incognitoButton()).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByText('still mine').length).toBeGreaterThan(0);
  });

  it('asks before opening a saved chat from the list, and opens it on "yes"', async () => {
    openApp(true, [savedChat]);
    await userEvent.click(incognitoButton());
    await say('not kept');
    await openFromList(/^a kept chat/);
    // The list closed, and the question is on the chat screen, with the incognito chat still there.
    await waitFor(() => expect(question()).toHaveFocus());
    expect(screen.getAllByText('not kept').length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole('button', { name: 'כן, למחוק' }));
    expect(await screen.findByText('kept answer')).toBeInTheDocument();
    expect(screen.queryByText('not kept')).not.toBeInTheDocument();
    await expectAnnounced(INCOGNITO_ENDED_MESSAGE);
  });

  it('is dropped without a question when the app changes hands', async () => {
    const { hands } = openApp(true);
    await userEvent.click(incognitoButton());
    await say('a grown-up question');
    await userEvent.click(incognitoButton());
    expect(question()).toBeInTheDocument();
    hands.settings = { ...hands.settings, parentUse: undefined };
    act(() => void window.dispatchEvent(new Event('storage')));
    expect(question()).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'שיחה בסתר' })).not.toBeInTheDocument();
    expect(screen.queryByText('a grown-up question')).not.toBeInTheDocument();
  });

  it('keeps the update notice away while incognito, even while the chat is empty', async () => {
    const updates: UpdateServices = { current: 'a'.repeat(40), deployed: async () => 'b'.repeat(40), reload: () => undefined, isOnline: () => true };
    openApp(true, [], updates);
    expect(await screen.findByText(UPDATE_MESSAGE)).toBeInTheDocument();
    await userEvent.click(incognitoButton());
    expect(screen.queryByText(UPDATE_MESSAGE)).not.toBeInTheDocument();
    await userEvent.click(incognitoButton());
    expect(await screen.findByText(UPDATE_MESSAGE)).toBeInTheDocument();
  });
});
