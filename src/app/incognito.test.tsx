import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { AiError, type ChatResult } from '../../packages/llm-providers/src/providers';
import type { ChatRequest } from '../ai/send';
import type { Chat, DrawPick, ParentPick, ToolsPick } from '../core/chat';
import { INCOGNITO_ENDED_MESSAGE, INCOGNITO_MESSAGE, INCOGNITO_SAVE_FAILED_MESSAGE, INCOGNITO_SAVE_WAIT_MESSAGE, INCOGNITO_SAVED_MESSAGE, INCOGNITO_STARTED_MESSAGE, NOT_SAVED_MESSAGE, UPDATE_MESSAGE } from '../core/kidMessages';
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

/** `addFails`: the phone refuses to add a chat (as a full storage would). */
function setUp(parentUse: boolean, send: Send = answersNow, saved: LastPicks = {}, initial: Chat[] = [], addFails = false) {
  const store = memoryStore(initial);
  if (addFails) store.add = () => Promise.reject(new DOMException('full', 'QuotaExceededError'));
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

function hookFor(parentUse: boolean, send: Send = answersNow, saved: LastPicks = {}, addFails = false) {
  const phone = setUp(parentUse, send, saved, [], addFails);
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

/** Holds the store's next adds until `release` is called, as a slow phone would. */
function holdAdd(store: ReturnType<typeof memoryStore>) {
  const add = store.add.bind(store);
  const waiting: (() => void)[] = [];
  store.add = (chat) => new Promise<boolean>((resolve) => waiting.push(() => void add(chat).then(resolve)));
  return {
    release: () => act(async () => {
      for (const go of waiting.splice(0)) go();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }),
    pending: () => waiting.length,
  };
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

describe('saving an incognito chat', () => {
  it('adds the whole chat as an ordinary parent\'s own chat, keeps it on the screen, and keeps what follows', async () => {
    const { hook, store, asked, last } = hookFor(true, answersNow, { pick: PICK });
    act(() => void hook.result.current.startIncognitoChat());
    await sendNow(hook, 'worth keeping');
    const id = hook.result.current.chat.id;
    let saved = false;
    await act(async () => {
      saved = await hook.result.current.saveIncognito();
    });
    expect(saved).toBe(true);
    expect(hook.result.current.incognito).toBe(false);
    expect(hook.result.current.notSaved).toBe(false);
    expect(hook.result.current.chat).toMatchObject({ id, parentUse: true, pick: PICK });
    expect(hook.result.current.chat).not.toHaveProperty('incognito');
    // Added, never put over another chat, and with no mark.
    expect(asked).toHaveLength(1);
    expect(store.chats.get(id)).not.toHaveProperty('incognito');
    expect(store.chats.get(id)?.messages.map((m) => m.text)).toEqual(['worth keeping', 'answer']);
    expect((await hook.result.current.listChats()).map((c) => [c.id, c.parentUse])).toEqual([[id, true]]);
    // From now on it is kept like any parent's own chat: its next message and answer, and its picks.
    await sendNow(hook, 'and more');
    await waitFor(() => expect(store.chats.get(id)?.messages).toHaveLength(4));
    const other: ParentPick = { provider: 'venice', model: 'qwen', search: 'on' };
    act(() => void hook.result.current.setPick(other));
    expect(last.picks.pick).toEqual(other);
  });

  it('saves nothing for an empty chat, a chat that is not incognito, or in her use', async () => {
    const { hook, asked } = hookFor(true);
    let saved = true;
    await act(async () => {
      saved = await hook.result.current.saveIncognito();
    });
    expect(saved).toBe(false);
    act(() => void hook.result.current.startIncognitoChat());
    await act(async () => {
      saved = await hook.result.current.saveIncognito();
    });
    expect(saved).toBe(false);
    expect(hook.result.current.incognito).toBe(true);
    expect(asked).toEqual([]);

    const hers = hookFor(false);
    await sendNow(hers.hook, 'hers');
    await act(async () => {
      saved = await hers.hook.result.current.saveIncognito();
    });
    expect(saved).toBe(false);
  });

  it('saves nothing while an answer is being written', async () => {
    const { hook, asked } = hookFor(true, hangs);
    act(() => void hook.result.current.startIncognitoChat());
    act(() => void hook.result.current.send('long'));
    await waitFor(() => expect(hook.result.current.writing).toBe(true));
    let saved = true;
    await act(async () => {
      saved = await hook.result.current.saveIncognito();
    });
    expect(saved).toBe(false);
    expect(hook.result.current.incognito).toBe(true);
    act(() => hook.result.current.stop());
    await settle();
    expect(asked).toEqual([]);
  });

  it('leaves the chat incognito when the phone refuses to save it', async () => {
    const { hook, store } = hookFor(true, answersNow, {}, true);
    act(() => void hook.result.current.startIncognitoChat());
    await sendNow(hook, 'try to keep');
    let saved = true;
    await act(async () => {
      saved = await hook.result.current.saveIncognito();
    });
    expect(saved).toBe(false);
    expect(hook.result.current.incognito).toBe(true);
    expect(hook.result.current.chat.incognito).toBe(true);
    expect(store.chats.size).toBe(0);
  });

  it('sends nothing while the chat is being saved', async () => {
    const { hook, store } = hookFor(true);
    let finish: (added: boolean) => void = () => undefined;
    const add = store.add.bind(store);
    store.add = (chat) =>
      new Promise<boolean>((resolve) => {
        finish = (go) => void add(chat).then((added) => resolve(go && added));
      });
    act(() => void hook.result.current.startIncognitoChat());
    await sendNow(hook, 'first');
    let saving: Promise<boolean> = Promise.resolve(false);
    act(() => {
      saving = hook.result.current.saveIncognito();
    });
    act(() => {
      expect(hook.result.current.send('meanwhile')).toBe(false);
    });
    await act(async () => {
      finish(true);
      await saving;
    });
    expect(hook.result.current.chat.messages.map((m) => m.text)).toEqual(['first', 'answer']);
    expect(hook.result.current.incognito).toBe(false);
  });

  it('does not ask a cut answer again into a chat that was saved meanwhile', async () => {
    const calls: ChatRequest[] = [];
    let fail: () => void = () => undefined;
    const cutOnce: Send = (request) => {
      calls.push(request);
      return new Promise((_, reject) => {
        fail = () => reject(new AiError('network'));
      });
    };
    const { hook, store } = hookFor(true, cutOnce);
    act(() => void hook.result.current.startIncognitoChat());
    act(() => void hook.result.current.send('cut short'));
    // The app leaves the screen and the phone cuts the call.
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await act(async () => fail());
    await waitFor(() => expect(hook.result.current.writing).toBe(false));
    let saved = false;
    await act(async () => {
      saved = await hook.result.current.saveIncognito();
    });
    expect(saved).toBe(true);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await settle();
    expect(calls).toHaveLength(1);
    expect(hook.result.current.chat).not.toHaveProperty('incognito');
    expect([...store.chats.values()][0]).not.toHaveProperty('incognito');
  });

  it('leaves the next answer\'s hold alone when the app changes hands during a save', async () => {
    let calls = 0;
    const firstAnswersThenHangs: Send = (request) => (++calls === 1 ? answersNow(request) : hangs(request));
    const { hook, store, hands } = hookFor(true, firstAnswersThenHangs);
    act(() => void hook.result.current.startIncognitoChat());
    await sendNow(hook, 'grown-up');
    const held = holdAdd(store);
    let saving: Promise<boolean> = Promise.resolve(false);
    act(() => {
      saving = hook.result.current.saveIncognito();
    });
    // The phone is handed back to her (App.tsx starts a new chat), and she writes at once.
    hands.settings = { ...hands.settings, parentUse: undefined };
    act(() => hook.result.current.startNewChat());
    act(() => {
      expect(hook.result.current.send('hers')).toBe(true);
    });
    await waitFor(() => expect(hook.result.current.writing).toBe(true));
    await held.release();
    await act(async () => void (await saving));
    // Her answer is still being written, so nothing else can start beside it.
    act(() => {
      expect(hook.result.current.send('again')).toBe(false);
    });
    expect(hook.result.current.chat.messages.map((m) => m.text)).toEqual(['hers', 'half']);
    // The parent's chat was saved all the same, as asked, beside hers, and stays out of her list.
    const kept = [...store.chats.values()].map((c) => [c.messages[0].text, c.parentUse === true]);
    expect(kept).toContainEqual(['grown-up', true]);
    expect(kept).toContainEqual(['hers', false]);
    expect((await hook.result.current.listChats()).map((c) => c.title)).toEqual(['hers']);
    act(() => hook.result.current.stop());
  });
});

describe('the incognito button on the chat screen', () => {
  async function say(text: string) {
    await userEvent.type(screen.getByLabelText('הודעה'), text);
    await userEvent.click(screen.getByRole('button', { name: 'שליחה' }));
    expect(await screen.findByText('answer')).toBeInTheDocument();
  }

  function openApp(parentUse: boolean, initial: Chat[] = [], updates?: UpdateServices, options: { send?: Send; addFails?: boolean } = {}) {
    const phone = setUp(parentUse, options.send ?? answersNow, {}, initial, options.addFails);
    render(<App services={phone.services} parent={fakeParent().parent} updates={updates} />);
    return phone;
  }

  const incognitoButton = () => screen.getByRole('button', { name: 'שיחה בסתר' });
  const question = () => screen.queryByText(/השיחה בסתר לא נשמרה\. מה לעשות/);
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
    await userEvent.click(screen.getByRole('button', { name: 'למחוק את השיחה' }));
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
    expect(screen.getByRole('group', { name: /השיחה בסתר לא נשמרה\. מה לעשות/ })).toBeInTheDocument();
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
    await userEvent.click(screen.getByRole('button', { name: 'למחוק את השיחה' }));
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
    await userEvent.click(screen.getByRole('button', { name: 'למחוק את השיחה' }));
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
  it('offers saving only once the chat has a message', async () => {
    openApp(true);
    await userEvent.click(incognitoButton());
    expect(screen.queryByRole('button', { name: 'לשמור ברשימת השיחות' })).not.toBeInTheDocument();
    await say('now there is one');
    expect(screen.getByRole('button', { name: 'לשמור ברשימת השיחות' })).toBeInTheDocument();
  });

  it('asks before saving from the note, and keeps it incognito on "cancel"', async () => {
    const { asked } = openApp(true);
    await userEvent.click(incognitoButton());
    await say('maybe keep');
    await userEvent.click(screen.getByRole('button', { name: 'לשמור ברשימת השיחות' }));
    const saveQuestion = screen.getByText(/לשמור את השיחה ברשימת השיחות\?/);
    expect(saveQuestion).toHaveFocus();
    expect(screen.getByRole('group', { name: /לשמור את השיחה ברשימת השיחות\?/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'ביטול' }));
    expect(screen.queryByText(/לשמור את השיחה ברשימת השיחות\?/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'לשמור ברשימת השיחות' })).toHaveFocus();
    expect(incognitoButton()).toHaveAttribute('aria-pressed', 'true');
    // Escape is "cancel" too.
    await userEvent.click(screen.getByRole('button', { name: 'לשמור ברשימת השיחות' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByText(/לשמור את השיחה ברשימת השיחות\?/)).not.toBeInTheDocument();
    await settle();
    expect(asked).toEqual([]);
  });

  it('saves from the note: the chat stays, is listed, and focus goes to the incognito button', async () => {
    const { store } = openApp(true);
    await userEvent.click(incognitoButton());
    await say('keep this one');
    await userEvent.click(screen.getByRole('button', { name: 'לשמור ברשימת השיחות' }));
    await userEvent.click(screen.getByRole('button', { name: 'לשמור' }));
    await waitFor(() => expect(incognitoButton()).toHaveAttribute('aria-pressed', 'false'));
    expect(incognitoButton()).toHaveFocus();
    expect(screen.queryByText(INCOGNITO_MESSAGE)).not.toBeInTheDocument();
    expect(screen.getAllByText('keep this one').length).toBeGreaterThan(0);
    await expectAnnounced(INCOGNITO_SAVED_MESSAGE);
    expect([...store.chats.values()].map((c) => c.messages[0].text)).toEqual(['keep this one']);
    await userEvent.click(screen.getByRole('button', { name: 'השיחות שלי' }));
    const list = within(await screen.findByRole('dialog', { name: 'השיחות שלי' }));
    expect(await list.findByRole('button', { name: /^keep this one/ })).toBeInTheDocument();
  });

  it('says why when the phone refuses to save, and the chat stays incognito', async () => {
    openApp(true, [], undefined, { addFails: true });
    await userEvent.click(incognitoButton());
    await say('cannot keep');
    await userEvent.click(screen.getByRole('button', { name: 'לשמור ברשימת השיחות' }));
    await userEvent.click(screen.getByRole('button', { name: 'לשמור' }));
    expect(await screen.findByText(INCOGNITO_SAVE_FAILED_MESSAGE, { selector: '.incognito-save-line' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'לשמור ברשימת השיחות' })).toHaveFocus());
    // Said once, by the button focus came back to, not again by the status line.
    expect(screen.getByRole('button', { name: 'לשמור ברשימת השיחות' })).toHaveAccessibleDescription(INCOGNITO_SAVE_FAILED_MESSAGE);
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(announced()).not.toBe(INCOGNITO_SAVE_FAILED_MESSAGE);
    expect(incognitoButton()).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText(NOT_SAVED_MESSAGE)).not.toBeInTheDocument();
  });

  it('waits for the answer: the save button says so and asks nothing', async () => {
    openApp(true, [], undefined, { send: hangs });
    await userEvent.click(incognitoButton());
    await userEvent.type(screen.getByLabelText('הודעה'), 'still writing');
    await userEvent.click(screen.getByRole('button', { name: 'שליחה' }));
    const save = await screen.findByRole('button', { name: 'לשמור ברשימת השיחות' });
    expect(save).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(save);
    expect(screen.getByText(INCOGNITO_SAVE_WAIT_MESSAGE, { selector: '.incognito-save-line' })).toBeInTheDocument();
    expect(screen.queryByText(/לשמור את השיחה ברשימת השיחות\?/)).not.toBeInTheDocument();
  });

  it('the leave question saves, then leaves as asked, and says "saved", not "deleted"', async () => {
    const { store } = openApp(true);
    await userEvent.click(incognitoButton());
    await say('save on the way out');
    await userEvent.click(screen.getByRole('button', { name: 'שיחה חדשה' }));
    const group = within(screen.getByRole('group', { name: /השיחה בסתר לא נשמרה/ }));
    // The note's own save button is not offered beside the question's.
    expect(screen.getAllByRole('button', { name: 'לשמור ברשימת השיחות' })).toHaveLength(1);
    expect(group.getAllByRole('button').map((b) => b.textContent)).toEqual(['לשמור ברשימת השיחות', 'למחוק את השיחה', 'ביטול']);
    await userEvent.click(group.getByRole('button', { name: 'לשמור ברשימת השיחות' }));
    await waitFor(() => expect(question()).not.toBeInTheDocument());
    expect(screen.queryByText('save on the way out')).not.toBeInTheDocument();
    expect(incognitoButton()).toHaveAttribute('aria-pressed', 'false');
    await expectAnnounced(INCOGNITO_SAVED_MESSAGE);
    expect([...store.chats.values()].map((c) => c.messages[0].text)).toEqual(['save on the way out']);
  });

  it('keeps the leave question open, with why, when the save fails', async () => {
    openApp(true, [], undefined, { addFails: true });
    await userEvent.click(incognitoButton());
    await say('stuck here');
    await userEvent.click(screen.getByRole('button', { name: 'שיחה חדשה' }));
    await userEvent.click(screen.getByRole('button', { name: 'לשמור ברשימת השיחות' }));
    expect(await screen.findByText(INCOGNITO_SAVE_FAILED_MESSAGE, { selector: '.incognito-save-line' })).toBeInTheDocument();
    expect(question()).toBeInTheDocument();
    expect(screen.getAllByText('stuck here').length).toBeGreaterThan(0);
    // Delete still works from there.
    await userEvent.click(screen.getByRole('button', { name: 'למחוק את השיחה' }));
    expect(question()).not.toBeInTheDocument();
    expect(screen.queryByText('stuck here')).not.toBeInTheDocument();
  });

  it('shows the update notice once the chat is saved', async () => {
    const updates: UpdateServices = { current: 'a'.repeat(40), deployed: async () => 'b'.repeat(40), reload: () => undefined, isOnline: () => true };
    openApp(true, [], updates);
    await userEvent.click(incognitoButton());
    await say('then update');
    expect(screen.queryByText(UPDATE_MESSAGE)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'לשמור ברשימת השיחות' }));
    await userEvent.click(screen.getByRole('button', { name: 'לשמור' }));
    expect(await screen.findByText(UPDATE_MESSAGE)).toBeInTheDocument();
  });
  it('does nothing else in the leave question while the save is being written', async () => {
    const { store } = openApp(true);
    await userEvent.click(incognitoButton());
    await say('slow phone');
    const held = holdAdd(store);
    await userEvent.click(screen.getByRole('button', { name: 'שיחה חדשה' }));
    await userEvent.click(screen.getByRole('button', { name: 'לשמור ברשימת השיחות' }));
    const group = screen.getByRole('group', { name: /השיחה בסתר לא נשמרה/ });
    expect(group).toHaveAttribute('aria-busy', 'true');
    // Each answer says it waits ("dimmed"), not only the group.
    for (const name of ['לשמור ברשימת השיחות', 'למחוק את השיחה', 'ביטול']) {
      expect(screen.getByRole('button', { name })).toHaveAttribute('aria-disabled', 'true');
    }
    await userEvent.click(screen.getByRole('button', { name: 'למחוק את השיחה' }));
    await userEvent.click(screen.getByRole('button', { name: 'ביטול' }));
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'לשמור ברשימת השיחות' }));
    expect(question()).toBeInTheDocument();
    expect(held.pending()).toBe(1);
    await held.release();
    await waitFor(() => expect(question()).not.toBeInTheDocument());
    await expectAnnounced(INCOGNITO_SAVED_MESSAGE);
    expect(store.chats.size).toBe(1);
  });

  it('does nothing else in the note\'s question while the save is being written', async () => {
    const { store } = openApp(true);
    await userEvent.click(incognitoButton());
    await say('slow again');
    const held = holdAdd(store);
    await userEvent.click(screen.getByRole('button', { name: 'לשמור ברשימת השיחות' }));
    await userEvent.click(screen.getByRole('button', { name: 'לשמור' }));
    expect(screen.getByRole('group', { name: /לשמור את השיחה ברשימת השיחות\?/ })).toHaveAttribute('aria-busy', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'ביטול' }));
    await userEvent.click(screen.getByRole('button', { name: 'לשמור' }));
    expect(held.pending()).toBe(1);
    expect(screen.getByText(/לשמור את השיחה ברשימת השיחות\?/)).toBeInTheDocument();
    // Leaving waits too.
    await userEvent.click(incognitoButton());
    expect(question()).not.toBeInTheDocument();
    await held.release();
    await waitFor(() => expect(incognitoButton()).toHaveAttribute('aria-pressed', 'false'));
    expect(incognitoButton()).toHaveFocus();
    expect(store.chats.size).toBe(1);
  });

  it('says and does nothing more on the screen when the app changed hands during the save', async () => {
    const { store, hands } = openApp(true);
    await userEvent.click(incognitoButton());
    await say('handed back mid-save');
    const held = holdAdd(store);
    await userEvent.click(screen.getByRole('button', { name: 'שיחה חדשה' }));
    await userEvent.click(screen.getByRole('button', { name: 'לשמור ברשימת השיחות' }));
    hands.settings = { ...hands.settings, parentUse: undefined };
    act(() => void window.dispatchEvent(new Event('storage')));
    await held.release();
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(announced()).not.toBe(INCOGNITO_SAVED_MESSAGE);
    expect(screen.queryByText('השיחה הזאת כבר לא באייפון.')).not.toBeInTheDocument();
    expect(screen.queryByText('handed back mid-save')).not.toBeInTheDocument();
    // Saved as the parent asked, as a parent's own chat.
    expect([...store.chats.values()].map((c) => c.parentUse)).toEqual([true]);
  });

  it('takes the "wait" line away once the answer has ended', async () => {
    let finish: () => void = () => undefined;
    const answersLater: Send = (request) =>
      new Promise((resolve) => {
        request.onDelta('slow answer');
        finish = () => resolve({ text: 'slow answer', finishReason: 'stop' });
      });
    openApp(true, [], undefined, { send: answersLater });
    await userEvent.click(incognitoButton());
    await userEvent.type(screen.getByLabelText('הודעה'), 'waiting');
    await userEvent.click(screen.getByRole('button', { name: 'שליחה' }));
    await userEvent.click(await screen.findByRole('button', { name: 'לשמור ברשימת השיחות' }));
    expect(screen.getByText(INCOGNITO_SAVE_WAIT_MESSAGE, { selector: '.incognito-save-line' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'לשמור ברשימת השיחות' })).toHaveAccessibleDescription(INCOGNITO_SAVE_WAIT_MESSAGE);
    await act(async () => finish());
    await waitFor(() => expect(screen.queryByText(INCOGNITO_SAVE_WAIT_MESSAGE, { selector: '.incognito-save-line' })).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'לשמור ברשימת השיחות' })).not.toHaveAttribute('aria-disabled');
  });
  it('says and does nothing more when the app changed hands and back during the save', async () => {
    const { store, hands } = openApp(true);
    await userEvent.click(incognitoButton());
    await say('away and back');
    const held = holdAdd(store);
    await userEvent.click(screen.getByRole('button', { name: 'שיחה חדשה' }));
    await userEvent.click(screen.getByRole('button', { name: 'לשמור ברשימת השיחות' }));
    hands.settings = { ...hands.settings, parentUse: undefined };
    act(() => void window.dispatchEvent(new Event('storage')));
    hands.settings = { ...hands.settings, parentUse: true };
    act(() => void window.dispatchEvent(new Event('storage')));
    await say('a new grown-up chat');
    await held.release();
    await new Promise((resolve) => setTimeout(resolve, 900));
    // The new chat is left alone, and nothing is said about the old one.
    expect(screen.getAllByText('a new grown-up chat').length).toBeGreaterThan(0);
    expect(announced()).not.toBe(INCOGNITO_SAVED_MESSAGE);
    expect([...store.chats.values()].map((c) => c.messages[0].text).sort()).toEqual(['a new grown-up chat', 'away and back']);
  });

  it('opens nothing from the list while a save is being written, and says no chat is gone', async () => {
    const { store } = openApp(true, [savedChat]);
    await userEvent.click(incognitoButton());
    await say('saving first');
    const held = holdAdd(store);
    await userEvent.click(screen.getByRole('button', { name: 'לשמור ברשימת השיחות' }));
    await userEvent.click(screen.getByRole('button', { name: 'לשמור' }));
    await userEvent.click(screen.getByRole('button', { name: 'השיחות שלי' }));
    const list = within(await screen.findByRole('dialog', { name: 'השיחות שלי' }));
    await userEvent.click(await list.findByRole('button', { name: /^a kept chat/ }));
    expect(screen.queryByText('השיחה הזאת כבר לא באייפון.')).not.toBeInTheDocument();
    await held.release();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'השיחות שלי' })).not.toBeInTheDocument());
    expect(screen.queryByText('kept answer')).not.toBeInTheDocument();
    expect(screen.getAllByText('saving first').length).toBeGreaterThan(0);
  });
});
