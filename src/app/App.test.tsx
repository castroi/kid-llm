import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiError, ENCLAVE_STEPS, type ChatResult, type EnclaveReport } from '../../packages/llm-providers/src/providers';
import type { AiProviderId } from '../../packages/llm-providers/src/catalog';
import type { ChatRequest } from '../ai/send';
import { MAX_MESSAGE_CHARS, type Chat } from '../core/chat';
import { LIMIT_MESSAGE, NOT_SAVED_MESSAGE, PARENT_USE_MESSAGE, SETUP_MESSAGE } from '../core/kidMessages';
import type { ChatStore } from '../storage/chatStore';
import type { Settings } from '../storage/settings';
import { THEME_KEY } from '../storage/theme';
import { fakeParent } from '../test/fakeParent';
import { App } from './App';
import type { Services } from './useChat';

const SETTINGS: Settings = {
  provider: 'venice',
  models: { chat: 'model-chat', search: 'model-search', math: 'model-math', draw: 'model-draw', tools: '' },
  systemPrompt: 'Be kind.',
  childName: 'נועה',
  dailyLimit: null,
};

type Send = (request: ChatRequest) => Promise<ChatResult>;

/** A provider that writes the given pieces and finishes. */
const answers =
  (...pieces: string[]): Send =>
  async (request) => {
    for (const piece of pieces) request.onDelta(piece);
    return { text: pieces.join(''), finishReason: 'stop' };
  };

/** A provider that writes the given pieces and then keeps the call open until she stops it. */
const hangsAfter =
  (...pieces: string[]): Send =>
  (request) =>
    new Promise((_, reject) => {
      for (const piece of pieces) request.onDelta(piece);
      request.signal?.addEventListener('abort', () => reject(new AiError('cancelled')));
    });

function fakeStore(): ChatStore & { saved: Chat[]; updated: Chat[] } {
  const saved: Chat[] = [];
  const updated: Chat[] = [];
  return {
    saved,
    updated,
    list: async () => [],
    get: async () => undefined,
    all: async () => [],
    save: async (chat) => void saved.push(chat),
    add: async (chat) => {
      saved.push(chat);
      return true;
    },
    update: async (chat) => {
      updated.push(chat);
      return true;
    },
    rename: async () => true,
    edit: async () => false,
    clear: async () => undefined,
    close: () => undefined,
  };
}

interface Options {
  settings?: Partial<Settings>;
  apiKey?: string;
  send?: Send;
  store?: ChatStore | null;
  sentToday?: number;
  /** The phone refuses to write the daily count. */
  countFails?: boolean;
  checkEnclave?: Services['checkEnclave'];
  listModels?: Services['listModels'];
  /** A key for each provider, where a test needs them apart; otherwise `apiKey` for every provider. */
  apiKeys?: Partial<Record<AiProviderId, string>>;
}

function open(options: Options = {}) {
  const requests: ChatRequest[] = [];
  const send = options.send ?? answers('היי ', 'לך!');
  const store = options.store === undefined ? fakeStore() : options.store;
  let sent = options.sentToday ?? 0;
  let id = 0;
  const copyText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
  const problems: string[] = [];
  const services: Services = {
    store,
    loadSettings: () => ({ ...SETTINGS, ...options.settings }),
    loadApiKey: (provider) => options.apiKeys?.[provider] ?? options.apiKey ?? 'sk-test',
    sendChat: (request) => {
      requests.push(request);
      return send(request);
    },
    prepareAttachment: () => Promise.reject(new Error('no files in this test')),
    generateImage: () => Promise.reject(new Error('no drawing in this test')),
    sentToday: () => sent,
    countMessage: () => {
      if (options.countFails) return false;
      sent += 1;
      return true;
    },
    now: () => 1_700_000_000_000 + id,
    newId: () => `id-${++id}`,
    copyText,
    noteSendProblem: (problem) => problems.push(problem),
    ...(options.checkEnclave ? { checkEnclave: options.checkEnclave } : {}),
    ...(options.listModels ? { listModels: options.listModels } : {}),
  };
  render(<App services={services} parent={fakeParent().parent} />);
  return { requests, store, copyText, problems, sentNow: () => sent };
}

const box = () => screen.getByLabelText('הודעה') as HTMLTextAreaElement;
const sendButton = () => screen.getByRole('button', { name: 'שליחה' });

async function say(text: string) {
  await userEvent.type(box(), text);
  await userEvent.click(sendButton());
}

describe('opening screen', () => {
  it("greets her by name, shows every mode by its name, and the chosen mode's model where she writes", () => {
    open();
    expect(screen.getByRole('heading', { name: 'היי נועה, על מה נדבר היום?' })).toBeInTheDocument();
    const modes = within(screen.getByRole('group', { name: 'מצב' })).getAllByRole('button');
    expect(modes.map((m) => m.textContent)).toEqual(['שיחהלדבר על כל דבר', 'חיפושלמצוא תשובות באינטרנט', 'חשבוןעזרה בתרגילים', 'ציורליצור תמונה', 'כליםנסיעות ועוד']);
    expect(document.querySelector('.composer-model')).toHaveTextContent('model-chat');
  });

  it('shows no model for a mode that has none', () => {
    open({ settings: { models: { chat: '', search: '', math: '', draw: '', tools: '' } } });
    expect(document.querySelector('.composer-model')).toBeNull();
  });

  it('greets without a name when the parent gave none', () => {
    open({ settings: { childName: '' } });
    expect(screen.getByRole('heading', { name: 'היי, על מה נדבר היום?' })).toBeInTheDocument();
  });

  it('starts on plain chat and lets her pick any mode', async () => {
    open();
    const group = within(screen.getByRole('group', { name: 'מצב' }));
    expect(group.getByRole('button', { name: /שיחה/ })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(group.getByRole('button', { name: /חשבון/ }));
    expect(group.getByRole('button', { name: /חשבון/ })).toHaveAttribute('aria-pressed', 'true');
    expect(group.getByRole('button', { name: /חיפוש/ })).toBeEnabled();
    expect(group.getByRole('button', { name: /ציור/ })).toBeEnabled();
  });

  it('tells her to call a parent, and sends nothing, until a parent has set the chat up', async () => {
    const noKey = open({ apiKey: '' });
    expect(screen.getByText(SETUP_MESSAGE)).toBeInTheDocument();
    await userEvent.type(box(), 'שלום');
    expect(sendButton()).toBeDisabled();
    expect(noKey.requests).toHaveLength(0);
  });

  it('says the same when the mode she is in has no model yet', () => {
    open({ settings: { models: { ...SETTINGS.models, chat: '' } } });
    expect(screen.getByText(SETUP_MESSAGE)).toBeInTheDocument();
  });
});

describe('chatting', () => {
  it('shows her message, writes the answer as it arrives, and names the chat after her message', async () => {
    const { requests } = open();
    await say('למה השמיים כחולים?');
    expect(await screen.findByText('היי לך!')).toBeInTheDocument();
    expect(screen.getByText('למה השמיים כחולים?', { selector: '.bubble' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'למה השמיים כחולים?' })).toBeInTheDocument();
    expect(box().value).toBe('');
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      provider: 'venice',
      model: 'model-chat',
      systemPrompt: 'Be kind.',
      apiKey: 'sk-test',
      messages: [{ role: 'user', content: 'למה השמיים כחולים?' }],
    });
  });

  it('resends the whole conversation with each new message', async () => {
    const { requests } = open();
    await say('אחת');
    await screen.findByText('היי לך!');
    await say('שתיים');
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1].messages).toEqual([
      { role: 'user', content: 'אחת' },
      { role: 'assistant', content: 'היי לך!' },
      { role: 'user', content: 'שתיים' },
    ]);
  });

  it("asks for zero data retention only for a model the provider's list tagged ZDR", async () => {
    const tagged = open({ settings: { provider: 'payperq', zdr: ['model-chat'] } });
    await say('שלום');
    await screen.findByText('היי לך!');
    expect(tagged.requests[0]).toMatchObject({ model: 'model-chat', zdr: true });
    cleanup();
    const plain = open();
    await say('שלום');
    await screen.findByText('היי לך!');
    expect(plain.requests[0].zdr).toBeUndefined();
  });

  it("asks for end-to-end encryption for a model the provider's list tagged E2EE", async () => {
    const { requests } = open({ settings: { e2ee: ['model-chat'] } });
    await say('שלום');
    await screen.findByText('היי לך!');
    expect(requests[0]).toMatchObject({ model: 'model-chat', e2ee: true });
  });

  it('marks an answer that came encrypted, under it and in what is kept, once the check passed', async () => {
    const store = fakeStore();
    const send: Send = async (request) => {
      request.onAttestedEncryption?.('e2ee-to-attested-model');
      return answers('היי ', 'לך!')(request);
    };
    open({ store, send, settings: { e2ee: ['model-chat'] } });
    await say('שלום');
    await screen.findByText('היי לך!');
    expect(screen.getByText(/^שיחה ·/).textContent).toMatch(/^שיחה · model-chat · מוצפן · /);
    await waitFor(() => expect(store.updated.at(-1)?.messages.at(-1)).toMatchObject({ role: 'assistant', e2ee: true }));
    // Her own message carries no mark.
    expect(store.updated.at(-1)?.messages[0]).not.toHaveProperty('e2ee');
  });

  it('keeps the mark on an answer she stopped after it came encrypted', async () => {
    const store = fakeStore();
    const send: Send = (request) => {
      request.onAttestedEncryption?.('e2ee-to-attested-model');
      return hangsAfter('חצי ')(request);
    };
    open({ store, send, settings: { e2ee: ['model-chat'] } });
    await say('שלום');
    await screen.findByText('חצי');
    await userEvent.click(screen.getByRole('button', { name: 'עצירה' }));
    await waitFor(() => expect(store.updated.at(-1)?.messages.at(-1)).toMatchObject({ role: 'assistant', state: 'stopped', e2ee: true }));
  });

  it("marks an answer sealed to PayPerQ's enclave apart from Venice's E2EE, under it and in what is kept", async () => {
    const store = fakeStore();
    const send: Send = async (request) => {
      request.onAttestedEncryption?.('sealed-to-attested-ppq-proxy');
      return answers('היי ', 'לך!')(request);
    };
    open({ store, send, settings: { provider: 'payperq' } });
    await say('שלום');
    await screen.findByText('היי לך!');
    expect(screen.getByText(/^שיחה ·/).textContent).toMatch(/^שיחה · model-chat · מוצפן עד PayPerQ · /);
    await waitFor(() => expect(store.updated.at(-1)?.messages.at(-1)).toMatchObject({ role: 'assistant', ppqSealed: true }));
    expect(store.updated.at(-1)?.messages.at(-1)).not.toHaveProperty('e2ee');
  });

  it('marks nothing when the call did not say it went encrypted, even for an E2EE model', async () => {
    const store = fakeStore();
    open({ store, settings: { e2ee: ['model-chat'] } });
    await say('שלום');
    await screen.findByText('היי לך!');
    expect(screen.queryByText('מוצפן')).not.toBeInTheDocument();
    await waitFor(() => expect(store.updated.at(-1)?.messages.at(-1)).toMatchObject({ role: 'assistant' }));
    expect(store.updated.at(-1)?.messages.at(-1)).not.toHaveProperty('e2ee');
  });

  it('never asks for end-to-end encryption by a model name alone', async () => {
    const { requests } = open({ settings: { models: { ...SETTINGS.models, chat: 'e2ee-looking-name' } } });
    await say('שלום');
    await screen.findByText('היי לך!');
    expect(requests[0].model).toBe('e2ee-looking-name');
    expect(requests[0]).not.toHaveProperty('e2ee');
  });

  it('never sends her name to the provider', async () => {
    const { requests } = open();
    await say('שלום');
    await screen.findByText('היי לך!');
    expect(JSON.stringify(requests[0])).not.toContain('נועה');
  });

  it('shows the mode and the model under an answer, and keeps the model with the answer', async () => {
    const store = fakeStore();
    open({ store });
    await say('שלום');
    await screen.findByText('היי לך!');
    expect(screen.getByText(/^שיחה ·/).textContent).toMatch(/^שיחה · model-chat · /);
    await waitFor(() => expect(store.updated.at(-1)?.messages.at(-1)).toMatchObject({ role: 'assistant', model: 'model-chat' }));
    // Her own message has no model.
    expect(store.updated.at(-1)?.messages[0]).not.toHaveProperty('model');
  });

  it('uses the model of the mode she picked from the sheet', async () => {
    const { requests } = open();
    await userEvent.click(screen.getByRole('button', { name: 'שיחה' }));
    const sheet = within(screen.getByRole('dialog', { name: 'במה להשתמש עכשיו?' }));
    // Each mode is shown with the model behind it.
    expect(within(sheet.getByRole('button', { name: /חיפוש/ })).getByText('model-search')).toBeInTheDocument();
    expect(within(sheet.getByRole('button', { name: /ציור/ })).getByText('model-draw')).toBeInTheDocument();
    expect(document.querySelector('.composer-model')).toHaveTextContent('model-chat');
    await userEvent.click(sheet.getByRole('button', { name: /חשבון/ }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // The name where she writes follows the mode.
    expect(document.querySelector('.composer-model')).toHaveTextContent('model-math');
    await say('כמה זה 2+2?');
    await screen.findByText('היי לך!');
    expect(requests[0].model).toBe('model-math');
    expect(screen.getByText(/^חשבון ·/).textContent).toMatch(/^חשבון · model-math · /);
  });

  it('keeps the screen behind the mode sheet out of reach, closes on Escape and gives the focus back', async () => {
    open();
    const chip = screen.getByRole('button', { name: 'שיחה' });
    await userEvent.click(chip);
    const sheet = screen.getByRole('dialog');
    expect(sheet).toContainElement(document.activeElement as HTMLElement);
    expect(box().closest('[inert]')).not.toBeNull();
    expect(sheet.closest('[inert]')).toBeNull();

    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(box().closest('[inert]')).toBeNull();
    expect(chip).toHaveFocus();
  });

  it('starts a chat in the new chat while the old call is still ending', async () => {
    let calls = 0;
    const send: Send = (request) => (++calls === 1 ? hangsAfter('ישן')(request) : answers('חדש')(request));
    const { requests } = open({ send });
    await say('אחת');
    await screen.findByText('ישן');
    await userEvent.click(screen.getByRole('button', { name: 'שיחה חדשה' }));
    await say('שתיים');
    expect(await screen.findByText('חדש')).toBeInTheDocument();
    expect(screen.queryByText('ישן')).not.toBeInTheDocument();
    expect(requests[1].messages).toEqual([{ role: 'user', content: 'שתיים' }]);
  });

  it('closes the mode sheet without changing anything when she taps outside it', async () => {
    open();
    await userEvent.click(screen.getByRole('button', { name: 'שיחה' }));
    await userEvent.click(screen.getByRole('button', { name: 'סגירה' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'שיחה' })).toBeInTheDocument();
  });

  it('cuts a message that is longer than allowed', async () => {
    const { requests } = open();
    fireEvent.change(box(), { target: { value: 'א'.repeat(MAX_MESSAGE_CHARS + 500) } });
    await userEvent.click(sendButton());
    await screen.findByText('היי לך!');
    expect(requests[0].messages[0].content).toHaveLength(MAX_MESSAGE_CHARS);
    expect(box()).toHaveAttribute('maxlength', String(MAX_MESSAGE_CHARS));
  });

  it('does not send an empty message', async () => {
    const { requests } = open();
    await userEvent.type(box(), '   ');
    expect(sendButton()).toBeDisabled();
    fireEvent.submit(box().closest('form')!);
    expect(requests).toHaveLength(0);
  });

  it('starts a new, empty chat from the plus button', async () => {
    open();
    await say('שלום');
    await screen.findByText('היי לך!');
    await userEvent.click(screen.getByRole('button', { name: 'שיחה חדשה' }));
    expect(screen.getByRole('heading', { name: 'היי נועה, על מה נדבר היום?' })).toBeInTheDocument();
    expect(screen.queryByText('היי לך!')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'שיחה חדשה' })).toBeInTheDocument();
  });
});

describe('stopping', () => {
  it('shows the stop button while an answer is written, and keeps what was written when she stops', async () => {
    const { requests } = open({ send: hangsAfter('פעם אחת ') });
    await say('ספרי סיפור');
    expect(await screen.findByText('פעם אחת')).toBeInTheDocument();
    expect(screen.getByText(/כותבת עכשיו/).textContent).toBe('שיחה · model-chat · כותבת עכשיו');
    expect(screen.queryByRole('button', { name: 'שליחה' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'עצירה' }));
    expect(await screen.findByText(/עצרת כאן/)).toBeInTheDocument();
    expect(requests[0].signal?.aborted).toBe(true);
    expect(screen.getByText('פעם אחת')).toBeInTheDocument();
    expect(sendButton()).toBeInTheDocument();
    // Her stop is not a failure.
    expect(screen.queryByRole('button', { name: 'ננסה שוב' })).not.toBeInTheDocument();
  });

  it('removes the empty answer when she stops before anything was written', async () => {
    open({ send: hangsAfter() });
    await say('שלום');
    expect(await screen.findByText('חושבת...')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'עצירה' }));
    await waitFor(() => expect(screen.queryByText('חושבת...')).not.toBeInTheDocument());
    expect(screen.queryByText(/עצרת כאן/)).not.toBeInTheDocument();
  });

  it('does not send a second message while an answer is being written', async () => {
    const { requests } = open({ send: hangsAfter('רגע') });
    await say('אחת');
    await screen.findByText('רגע');
    await userEvent.type(box(), 'שתיים');
    fireEvent.submit(box().closest('form')!);
    expect(requests).toHaveLength(1);
    expect(box().value).toBe('שתיים');
  });

  it('stops the answer and leaves it out of the new chat when she starts a new chat meanwhile', async () => {
    const { requests } = open({ send: hangsAfter('ישן') });
    await say('אחת');
    await screen.findByText('ישן');
    await userEvent.click(screen.getByRole('button', { name: 'שיחה חדשה' }));
    expect(requests[0].signal?.aborted).toBe(true);
    await waitFor(() => expect(screen.queryByText('ישן')).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'היי נועה, על מה נדבר היום?' })).toBeInTheDocument();
    expect(sendButton()).toBeInTheDocument();
  });
});

describe('when something fails', () => {
  it('says there is no internet and tries again with the same message, not a second copy', async () => {
    let calls = 0;
    const send: Send = (request) => (++calls === 1 ? Promise.reject(new AiError('network', 'TypeError')) : answers('הנה!')(request));
    const { requests } = open({ send });
    await say('שלום');
    expect(await screen.findByText('אין אינטרנט כרגע. ננסה שוב?')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'ננסה שוב' }));
    expect(await screen.findByText('הנה!')).toBeInTheDocument();
    expect(requests[1].messages).toEqual(requests[0].messages);
    expect(screen.getAllByText('שלום', { selector: '.bubble' })).toHaveLength(1);
    expect(screen.queryByText('אין אינטרנט כרגע. ננסה שוב?')).not.toBeInTheDocument();
  });

  it("sends her to a parent for a problem only a parent can fix, and never shows the provider's own words", async () => {
    const { problems } = open({ send: () => Promise.reject(new AiError('unauthorized', '401 secret provider text')) });
    await say('שלום');
    expect(await screen.findByText('משהו לא עובד. כדאי לקרוא לאבא או לאמא.')).toBeInTheDocument();
    // The detail goes to the parent area's in-memory list only.
    expect(problems).toEqual(['unauthorized: 401 secret provider text']);
    expect(screen.queryByRole('button', { name: 'ננסה שוב' })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('secret provider text');
    expect(document.body.textContent).not.toContain('401');
  });

  it('treats an unexpected error like a broken answer, without showing its text', async () => {
    const { problems } = open({ send: () => Promise.reject(new Error('internal detail')) });
    await say('שלום');
    expect(await screen.findByText('משהו לא עבד הפעם. ננסה שוב?')).toBeInTheDocument();
    expect(problems).toEqual(['bad-response']);
    expect(document.body.textContent).not.toContain('internal detail');
  });

  it('keeps the part of an answer that arrived before the failure, marked as cut off', async () => {
    const send: Send = async (request) => {
      request.onDelta('חצי תשובה');
      throw new AiError('network');
    };
    open({ send });
    await say('שלום');
    expect(await screen.findByText(/התשובה נקטעה/)).toBeInTheDocument();
    expect(screen.getByText('חצי תשובה')).toBeInTheDocument();
  });

  it('keeps the answer she had when asking for another one fails or is stopped before anything new arrives', async () => {
    let calls = 0;
    const send: Send = (request) => (++calls === 1 ? answers('ראשונה')(request) : calls === 2 ? Promise.reject(new AiError('network')) : hangsAfter()(request));
    const store = fakeStore();
    const { sentNow } = open({ send, store, settings: { dailyLimit: 5 } });
    await say('שלום');
    await screen.findByText('ראשונה');

    await userEvent.click(screen.getByRole('button', { name: 'נסי שוב' }));
    expect(await screen.findByText('אין אינטרנט כרגע. ננסה שוב?')).toBeInTheDocument();
    expect(screen.getByText('ראשונה')).toBeInTheDocument();
    // No new answer arrived, so nothing was taken from her day.
    expect(sentNow()).toBe(1);

    await userEvent.click(screen.getByRole('button', { name: 'נסי שוב' }));
    await userEvent.click(await screen.findByRole('button', { name: 'עצירה' }));
    expect(await screen.findByText('ראשונה')).toBeInTheDocument();
    await waitFor(() => expect(store.updated.length).toBeGreaterThanOrEqual(3));
    expect(store.updated.at(-1)!.messages.map((m) => m.text)).toEqual(['שלום', 'ראשונה']);
  });

  it('asks again for the last answer with "נסי שוב", replacing it', async () => {
    let calls = 0;
    const send: Send = (request) => answers(++calls === 1 ? 'ראשונה' : 'שנייה')(request);
    const { requests } = open({ send });
    await say('שלום');
    await screen.findByText('ראשונה');
    await userEvent.click(screen.getByRole('button', { name: 'נסי שוב' }));
    expect(await screen.findByText('שנייה')).toBeInTheDocument();
    expect(screen.queryByText('ראשונה')).not.toBeInTheDocument();
    expect(requests[1].messages).toEqual([{ role: 'user', content: 'שלום' }]);
  });
});

describe('the daily limit', () => {
  it('counts each message she sends', async () => {
    const { sentNow } = open({ settings: { dailyLimit: 5 } });
    await say('שלום');
    await screen.findByText('היי לך!');
    expect(sentNow()).toBe(1);
  });

  it('stops her kindly at the limit, sends nothing and keeps what she typed', async () => {
    const { requests, sentNow } = open({ settings: { dailyLimit: 2 }, sentToday: 2 });
    await say('עוד אחת');
    expect(await screen.findByText(LIMIT_MESSAGE)).toBeInTheDocument();
    expect(requests).toHaveLength(0);
    expect(sentNow()).toBe(2);
    expect(box().value).toBe('עוד אחת');
  });

  it('counts asking for another answer like a message, and refuses it at the limit', async () => {
    const { requests, sentNow } = open({ settings: { dailyLimit: 2 } });
    await say('שלום');
    await screen.findByText('היי לך!');
    await userEvent.click(screen.getByRole('button', { name: 'נסי שוב' }));
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(sentNow()).toBe(2);

    await userEvent.click(await screen.findByRole('button', { name: 'נסי שוב' }));
    expect(await screen.findByText(LIMIT_MESSAGE)).toBeInTheDocument();
    expect(requests).toHaveLength(2);
    expect(screen.getByText('היי לך!')).toBeInTheDocument();
  });

  it('does not count trying again after a failure', async () => {
    let calls = 0;
    const send: Send = (request) => (++calls === 1 ? Promise.reject(new AiError('network')) : answers('הנה!')(request));
    const { sentNow } = open({ settings: { dailyLimit: 1 }, send });
    await say('שלום');
    await userEvent.click(await screen.findByRole('button', { name: 'ננסה שוב' }));
    expect(await screen.findByText('הנה!')).toBeInTheDocument();
    expect(sentNow()).toBe(1);
  });

  it('still holds when the phone cannot write the count', async () => {
    const { requests } = open({ settings: { dailyLimit: 1 }, countFails: true });
    await say('אחת');
    await screen.findByText('היי לך!');
    await say('שתיים');
    expect(await screen.findByText(LIMIT_MESSAGE)).toBeInTheDocument();
    expect(requests).toHaveLength(1);
  });
});

describe("a parent's own use", () => {
  it('is off unless the parent switched it on: no notice, and the call asks for nothing but a child\'s chat', async () => {
    const { requests } = open();
    expect(screen.queryByText(PARENT_USE_MESSAGE)).not.toBeInTheDocument();
    await say('שלום');
    await screen.findByText('היי לך!');
    expect(requests[0]).not.toHaveProperty('kidUse');
    expect(requests[0].systemPrompt).toBe('Be kind.');
    expect(requests[0]).not.toHaveProperty('parentSystemPrompt');
  });

  it('says so on the chat screen for as long as it is on, and sends the call without the child baseline', async () => {
    const { requests } = open({ settings: { parentUse: true, parentSystemPrompt: 'Be brief.' } });
    expect(screen.getByRole('note')).toHaveTextContent(PARENT_USE_MESSAGE);
    await say('שלום');
    await screen.findByText('היי לך!');
    expect(requests[0].kidUse).toBe(false);
    // What was written for a parent goes; what was written for her ('Be kind.') stays on the phone.
    expect(requests[0].parentSystemPrompt).toBe('Be brief.');
    expect(requests[0].systemPrompt).toBe('');
    // Still there with a conversation on the screen.
    expect(screen.getByRole('note')).toHaveTextContent(PARENT_USE_MESSAGE);
  });

  it("saves a parent's own chat marked as the parent's, and does not call it unsaved", async () => {
    const store = fakeStore();
    const { requests } = open({ store, settings: { parentUse: true } });
    await say('שלום');
    await screen.findByText('היי לך!');
    await userEvent.click(screen.getByRole('button', { name: 'נסי שוב' }));
    await waitFor(() => expect(requests).toHaveLength(2));
    await screen.findByText('היי לך!');
    expect(store.saved).toHaveLength(1);
    await waitFor(() => expect(store.updated).toHaveLength(2));
    // Every write carries the mark that keeps the chat out of her list.
    expect([...store.saved, ...store.updated].every((chat) => chat.parentUse === true)).toBe(true);
    expect(screen.queryByText(NOT_SAVED_MESSAGE)).not.toBeInTheDocument();
  });

  it("makes an address the model wrote a link, shown by its site's name, only in a parent's own use", async () => {
    const text = 'חיפוש: [לחץ כאן](https://www.google.com/search?q=18V) או http://plain.example.com';
    open({ settings: { parentUse: true }, send: answers(text) });
    await say('שלום');
    const link = await screen.findByRole('link', { name: 'google.com' });
    expect(link).toHaveAttribute('href', 'https://www.google.com/search?q=18V');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toHaveAttribute('referrerpolicy', 'no-referrer');
    // Not https: stays text.
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByText('http://plain.example.com')).toBeInTheDocument();
  });

  it('shows only the real site when the label is itself an address', async () => {
    open({ settings: { parentUse: true }, send: answers('[https://google.com](https://evil.example.com/x) [www.google.com](https://bad.example.com) [לחפש ב-google.com](https://worse.example.com) [לאתר google．com.](https://worst.example.com)') });
    await say('שלום');
    expect(await screen.findByRole('link', { name: 'evil.example.com' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'bad.example.com' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'worse.example.com' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'worst.example.com' })).toBeInTheDocument();
    expect(screen.queryByText(/google/)).not.toBeInTheDocument();
  });

  it('never makes the model\'s address a link for her', async () => {
    open({ send: answers('[לחץ כאן](https://www.google.com/search?q=18V)') });
    await say('שלום');
    expect(await screen.findByText('https://www.google.com/search?q=18V')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('asks again without the child baseline on "try again" too', async () => {
    const { requests } = open({ settings: { parentUse: true } });
    await say('שלום');
    await screen.findByText('היי לך!');
    await userEvent.click(screen.getByRole('button', { name: 'נסי שוב' }));
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1].kidUse).toBe(false);
  });
});

describe('copying', () => {
  it('copies the answer as clean text and says so', async () => {
    const { copyText } = open({ send: answers('**מודגש** ו`קוד`') });
    await say('שלום');
    await screen.findByText('מודגש');
    await userEvent.click(screen.getByRole('button', { name: 'העתקה' }));
    expect(copyText).toHaveBeenCalledWith('מודגש וקוד');
    expect(await screen.findByText('הועתק!')).toBeInTheDocument();
  });

  it('changes nothing when the browser refuses to copy', async () => {
    const { copyText } = open();
    copyText.mockRejectedValue(new Error('denied'));
    await say('שלום');
    await screen.findByText('היי לך!');
    await userEvent.click(screen.getByRole('button', { name: 'העתקה' }));
    expect(screen.queryByText('הועתק!')).not.toBeInTheDocument();
  });
});

describe('copying her own message', () => {
  const mine = () => screen.getByRole('button', { name: 'העתקה של מה שכתבתי' });

  it('copies what she wrote exactly as she wrote it, signs and all, and says so', async () => {
    const { copyText } = open();
    await say('כמה זה 2*3*4 ו-**5**?');
    await screen.findByText('היי לך!');
    await userEvent.click(mine());
    expect(copyText).toHaveBeenCalledTimes(1);
    expect(copyText).toHaveBeenCalledWith('כמה זה 2*3*4 ו-**5**?');
    expect(await screen.findByText('הועתק!')).toBeInTheDocument();
    // A screen reader hears "copied" too: the button's own name gives way to what it shows.
    expect(screen.getByRole('button', { name: 'הועתק!' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'העתקה של מה שכתבתי' })).not.toBeInTheDocument();
    // The answer's own button is still there, and still says what it does.
    expect(screen.getByRole('button', { name: 'העתקה' })).toBeInTheDocument();
  });

  it('is there while the answer is still being written', async () => {
    const { copyText } = open({ send: () => new Promise(() => undefined) });
    await say('שלום');
    await userEvent.click(mine());
    expect(copyText).toHaveBeenCalledWith('שלום');
  });

  it('gives every message of hers its own button', async () => {
    const { copyText } = open();
    await say('ראשונה');
    await screen.findByText('היי לך!');
    await say('שנייה');
    await waitFor(() => expect(screen.getAllByText('היי לך!')).toHaveLength(2));
    const buttons = screen.getAllByRole('button', { name: 'העתקה של מה שכתבתי' });
    expect(buttons).toHaveLength(2);
    await userEvent.click(buttons[0]);
    expect(copyText).toHaveBeenCalledWith('ראשונה');
  });

  it('changes nothing when the browser refuses to copy', async () => {
    const { copyText } = open();
    copyText.mockRejectedValue(new Error('denied'));
    await say('שלום');
    await screen.findByText('היי לך!');
    await userEvent.click(mine());
    expect(screen.queryByText('הועתק!')).not.toBeInTheDocument();
  });
});

describe('how an answer is shown', () => {
  it('shows maths left to right inside Hebrew, code in its own box, and tags as plain text', async () => {
    open({ send: answers('התשובה: 3/4 = 6/8.\n```\nprint(1)\n```\n<b>לא מודגש</b>') });
    await say('שלום');
    const maths = await screen.findByText('3/4 = 6/8');
    expect(maths.tagName).toBe('BDI');
    expect(maths).toHaveAttribute('dir', 'ltr');
    expect(screen.getByText('print(1)').closest('pre')).toHaveAttribute('dir', 'ltr');
    expect(screen.getByText('<b>לא מודגש</b>')).toBeInTheDocument();
    expect(document.querySelector('.answer-text b')).toBeNull();
  });
});

describe('saving on the phone', () => {
  it('saves her message at once and the finished answer after it', async () => {
    const store = fakeStore();
    open({ store });
    await say('שלום');
    await screen.findByText('היי לך!');
    await waitFor(() => expect(store.updated).toHaveLength(1));
    expect(store.saved).toHaveLength(1);
    expect(store.saved[0].messages.map((m) => [m.role, m.text])).toEqual([['user', 'שלום']]);
    // The end of an answer is written only if the chat is still there (store.update), so a deleted chat can't come back.
    expect(store.updated[0].messages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'שלום'],
      ['assistant', 'היי לך!'],
    ]);
    expect(JSON.stringify([store.saved, store.updated])).not.toContain('sk-test');
  });

  it('says so when the phone could not save', async () => {
    const store = fakeStore();
    store.save = () => Promise.reject(new Error('full'));
    store.update = () => Promise.reject(new Error('full'));
    open({ store });
    await say('שלום');
    expect(await screen.findByText(NOT_SAVED_MESSAGE)).toBeInTheDocument();
  });

  it('still lets her chat when the browser has no storage at all, and says that nothing is kept', async () => {
    open({ store: null });
    expect(screen.getByText(NOT_SAVED_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByText('השיחות נשמרות רק באייפון הזה')).not.toBeInTheDocument();
    await say('שלום');
    expect(await screen.findByText('היי לך!')).toBeInTheDocument();
    expect(screen.getByText(NOT_SAVED_MESSAGE)).toBeInTheDocument();
  });

  it('keeps saying "not saved" when the first save failed and the chat is not on the phone at the end', async () => {
    const store = fakeStore();
    store.save = () => Promise.reject(new Error('full'));
    // Nothing to update: the chat never reached the phone.
    store.update = async () => false;
    open({ store });
    await say('שלום');
    await screen.findByText('היי לך!');
    expect(await screen.findByText(NOT_SAVED_MESSAGE)).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText(NOT_SAVED_MESSAGE)).toBeInTheDocument();
  });

  it('says chats are kept on this iPhone when they are', () => {
    open();
    expect(screen.getByText('השיחות נשמרות רק באייפון הזה')).toBeInTheDocument();
  });
});

/** A phone whose dark setting the test changes, as iOS does at sunset with Automatic on. */
function fakePhoneSetting(dark: boolean) {
  const listeners = new Set<() => void>();
  const setting = {
    matches: dark,
    addEventListener: (_: string, listener: () => void) => void listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => void listeners.delete(listener),
  };
  vi.stubGlobal('matchMedia', () => setting);
  return {
    listeners,
    change(next: boolean) {
      setting.matches = next;
      act(() => listeners.forEach((listener) => listener()));
    },
  };
}

describe('light and dark', () => {
  afterEach(() => {
    localStorage.removeItem(THEME_KEY);
    delete document.documentElement.dataset.theme;
    vi.unstubAllGlobals();
  });

  it('starts dark on a phone set to dark, and follows the phone until she picks', async () => {
    const phone = fakePhoneSetting(true);
    open();
    expect(document.documentElement.dataset.theme).toBe('dark');
    phone.change(false);
    expect(document.documentElement.dataset.theme).toBe('light');

    await userEvent.click(screen.getByRole('button', { name: 'מצב כהה' }));
    phone.change(false);
    expect(document.documentElement.dataset.theme).toBe('dark');

    cleanup();
    expect(phone.listeners.size).toBe(0);
  });

  it('starts light on a phone set to light, and she can turn it dark and back', async () => {
    open();
    const toggle = screen.getByRole('button', { name: 'מצב כהה' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(document.documentElement.dataset.theme).toBe('light');

    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');

    await userEvent.click(toggle);
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem(THEME_KEY)).toBe('light');
  });

  it('opens in the theme she picked last time', () => {
    localStorage.setItem(THEME_KEY, 'dark');
    open();
    expect(screen.getByRole('button', { name: 'מצב כהה' })).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });
});

describe("the parent's encryption check", () => {
  const passed: EnclaveReport = { passed: [...ENCLAVE_STEPS], failed: null, nonce: 'ab'.repeat(32), model: 'model-chat', keyAddress: `0x${'12'.repeat(20)}`, measurements: null };
  const bar = () => screen.queryByRole('button', { name: /בדיקת ההצפנה/ });

  it("in a parent's own use, the bar opens the panel, which checks the mode's model with the parent's key", async () => {
    const checkEnclave = vi.fn<NonNullable<Services['checkEnclave']>>().mockResolvedValue(passed);
    open({ checkEnclave, apiKey: 'sk-parent', settings: { e2ee: ['model-chat'], parentUse: true } });
    expect(checkEnclave).not.toHaveBeenCalled();
    await userEvent.click(bar()!);
    expect(await screen.findByRole('dialog', { name: 'בדיקת ההצפנה' })).toBeInTheDocument();
    expect(checkEnclave).toHaveBeenCalledWith('venice', 'model-chat', 'sk-parent', expect.any(AbortSignal));
    expect(await screen.findByText(/כל הבדיקות שהאפליקציה עושה עברו/)).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('button', { name: 'סגירה' })[1]);
    expect(screen.queryByRole('dialog', { name: 'בדיקת ההצפנה' })).not.toBeInTheDocument();
  });

  it('closes when its bar goes away (settings changed elsewhere), and does not reopen by itself when it comes back', async () => {
    const checkEnclave = vi.fn<NonNullable<Services['checkEnclave']>>().mockResolvedValue(passed);
    const settings: Partial<Settings> = { e2ee: ['model-chat'], parentUse: true };
    open({ checkEnclave, settings });
    await userEvent.click(bar()!);
    await screen.findByText(/כל הבדיקות שהאפליקציה עושה עברו/);
    settings.e2ee = [];
    act(() => void window.dispatchEvent(new Event('storage')));
    expect(screen.queryByRole('dialog', { name: 'בדיקת ההצפנה' })).not.toBeInTheDocument();
    expect(bar()).not.toBeInTheDocument();
    settings.e2ee = ['model-chat'];
    act(() => void window.dispatchEvent(new Event('storage')));
    expect(bar()).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'בדיקת ההצפנה' })).not.toBeInTheDocument();
    expect(checkEnclave).toHaveBeenCalledTimes(1);
  });

  it("a model changed while it is open gets a fresh check: the old result is never shown under the new model's name", async () => {
    const checkEnclave = vi.fn<NonNullable<Services['checkEnclave']>>().mockResolvedValueOnce(passed).mockReturnValueOnce(new Promise(() => undefined));
    const settings: Partial<Settings> = { e2ee: ['model-chat', 'model-chat-2'], parentUse: true, models: { ...SETTINGS.models } };
    open({ checkEnclave, settings });
    await userEvent.click(bar()!);
    await screen.findByText(/כל הבדיקות שהאפליקציה עושה עברו/);
    settings.models = { ...SETTINGS.models, chat: 'model-chat-2' };
    act(() => void window.dispatchEvent(new Event('storage')));
    const dialog = screen.getByRole('dialog', { name: 'בדיקת ההצפנה' });
    expect(within(dialog).getByText('model-chat-2')).toBeInTheDocument();
    expect(within(dialog).queryByText(/כל הבדיקות שהאפליקציה עושה עברו/)).not.toBeInTheDocument();
    expect(within(dialog).getByRole('status')).toHaveTextContent('בודקים עכשיו');
    expect(checkEnclave).toHaveBeenLastCalledWith('venice', 'model-chat-2', 'sk-test', expect.any(AbortSignal));
  });

  it('never for her: no bar and no panel while the app is used by a child', () => {
    const checkEnclave = vi.fn<NonNullable<Services['checkEnclave']>>().mockResolvedValue(passed);
    open({ checkEnclave, settings: { e2ee: ['model-chat'] } });
    expect(bar()).not.toBeInTheDocument();
    expect(checkEnclave).not.toHaveBeenCalled();
  });

  it('no bar for a model the list did not tag E2EE, for a mode that is never encrypted, or for another provider', async () => {
    const checkEnclave = vi.fn<NonNullable<Services['checkEnclave']>>().mockResolvedValue(passed);
    open({ checkEnclave, settings: { parentUse: true } });
    expect(bar()).not.toBeInTheDocument();
    cleanup();
    // Search goes plain even to an E2EE model (a parent's chat that searches: see the model picker's tests).
    cleanup();
    open({ checkEnclave, settings: { parentUse: true, provider: 'payperq', e2ee: ['model-chat'] } });
    expect(bar()).not.toBeInTheDocument();
  });
});

describe("PayPerQ's receipt under an answer", () => {
  const receipt = { fields: { v: 3, request_id: 'r1', request_id_source: 'enclave' as const, issued_at: null, requested_model: 'model-chat', resolved_model: 'model-chat', upstream: 'api.openai.com', upstream_model: 'gpt', served_model: null, route: 'direct', provider: 'openai', upstream_status: 200, served_status: 200, skipped: [], failed: [], upstream_selects_provider: false }, signatureSent: true };
  const withReceipt: Send = async (request) => {
    request.onReceipt?.(receipt);
    return answers('היי ', 'לך!')(request);
  };
  const button = () => screen.queryByRole('button', { name: 'הקבלה של PayPerQ' });

  it("in a parent's own use: kept with the answer, and its button opens the panel", async () => {
    const store = fakeStore();
    open({ store, send: withReceipt, settings: { provider: 'payperq', parentUse: true } });
    await say('שלום');
    await screen.findByText('היי לך!');
    await waitFor(() => expect(store.updated.at(-1)?.messages.at(-1)).toMatchObject({ role: 'assistant', ppqReceipt: receipt }));
    await userEvent.click(button()!);
    const panel = await screen.findByRole('dialog', { name: 'הקבלה של PayPerQ' });
    expect(panel).toHaveTextContent('לפי PayPerQ, הבקשה נשלחה אל api.openai.com');
    await userEvent.click(within(panel).getByRole('button', { name: 'סגירה' }));
    expect(screen.queryByRole('dialog', { name: 'הקבלה של PayPerQ' })).not.toBeInTheDocument();
  });

  it('tells the panel the answer came sealed, so it says where the receipt was written', async () => {
    const sealedWithReceipt: Send = async (request) => {
      request.onAttestedEncryption?.('sealed-to-attested-ppq-proxy');
      return withReceipt(request);
    };
    open({ send: sealedWithReceipt, settings: { provider: 'payperq', parentUse: true } });
    await say('שלום');
    await screen.findByText('היי לך!');
    await userEvent.click(button()!);
    expect(await screen.findByRole('dialog', { name: 'הקבלה של PayPerQ' })).toHaveTextContent('הקבלה הגיעה בתוך התשובה המוצפנת');
  });

  it('keeps a receipt tied to its call over a later one that is not', async () => {
    const tied = { ...receipt, sentRequestId: 'aa11', fields: { ...receipt.fields, request_id: 'aa11', request_id_source: 'client' as const } };
    const store = fakeStore();
    open({
      store,
      send: async (request) => {
        request.onReceipt?.(tied);
        request.onReceipt?.(receipt);
        return answers('היי ', 'לך!')(request);
      },
      settings: { provider: 'payperq', parentUse: true },
    });
    await say('שלום');
    await screen.findByText('היי לך!');
    await waitFor(() => expect(store.updated.at(-1)?.messages.at(-1)).toMatchObject({ ppqReceipt: tied }));
  });

  it('never for her: the receipt is kept for a parent, but she gets no button and no panel', async () => {
    const store = fakeStore();
    open({ store, send: withReceipt, settings: { provider: 'payperq' } });
    await say('שלום');
    await screen.findByText('היי לך!');
    await waitFor(() => expect(store.updated.at(-1)?.messages.at(-1)).toMatchObject({ ppqReceipt: receipt }));
    expect(button()).not.toBeInTheDocument();
    expect(screen.queryByText(/PayPerQ/)).not.toBeInTheDocument();
  });

  it('an answer with no receipt has no button', async () => {
    open({ settings: { provider: 'payperq', parentUse: true } });
    await say('שלום');
    await screen.findByText('היי לך!');
    expect(button()).not.toBeInTheDocument();
  });
});

describe("the model picker of a parent's own chat", () => {
  // A test that changes whether the page is shown never leaves it hidden for the next, even when it fails.
  afterEach(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });

  const list = async () => [
    { id: 'glm-flash', name: 'GLM Flash', kind: 'text' as const, privacy: 'private' as const, uncensored: false, tee: true, e2ee: true, webSearch: true, vision: false, functionCalling: false, maxImages: 1, price: null },
  ];

  it('offers only chat, drawing and tools in a parent\'s own chat: the picker sets model and search for text', async () => {
    open({ settings: { parentUse: true }, listModels: list });
    const modes = within(screen.getByRole('group', { name: 'מצב' })).getAllByRole('button');
    expect(modes.map((m) => m.textContent)).toEqual(['שיחהלדבר על כל דבר', 'ציורליצור תמונה', 'כליםנסיעות ועוד']);
    await userEvent.click(screen.getByRole('button', { name: 'שיחה' }));
    const sheet = within(screen.getByRole('dialog', { name: 'במה להשתמש עכשיו?' }));
    expect(sheet.getAllByRole('button').map((b) => b.querySelector('.mode-name')?.textContent)).toEqual(['שיחה', 'ציור', 'כלים']);
  });

  it("keeps every mode in her use", () => {
    open({ listModels: list });
    expect(within(screen.getByRole('group', { name: 'מצב' })).getAllByRole('button')).toHaveLength(5);
  });

  it("is offered only in a parent's own use, from the model's name next to the mode button", () => {
    open({ listModels: list });
    // Her use: the model's name is only shown.
    expect(screen.queryByRole('button', { name: /מודל:/ })).not.toBeInTheDocument();
    expect(screen.getByText('model-chat')).toBeInTheDocument();
  });

  it('opens from the model button, and the chat then goes with the picked model, search and provider', async () => {
    const { requests } = open({ settings: { parentUse: true }, listModels: list });
    const button = screen.getByRole('button', { name: 'מודל: model-chat, בלי חיפוש ברשת' });
    expect(button).toHaveAttribute('aria-haspopup', 'dialog');
    await userEvent.click(button);
    const sheet = screen.getByRole('dialog', { name: 'מודל לשיחה הזאת' });
    await userEvent.click(within(sheet).getByRole('radio', { name: 'המודל מחליט' }));
    await userEvent.click(await within(sheet).findByRole('button', { name: /glm-flash/ }));
    expect(screen.queryByRole('dialog', { name: 'מודל לשיחה הזאת' })).not.toBeInTheDocument();
    // Focus goes back to the button, which now names the pick.
    const picked = screen.getByRole('button', { name: 'מודל: glm-flash, חיפוש ברשת: המודל מחליט' });
    await waitFor(() => expect(picked).toHaveFocus());
    await say('מה חדש?');
    await screen.findByText('היי לך!');
    expect(requests[0]).toMatchObject({ provider: 'venice', model: 'glm-flash', webSearch: 'auto' });
    // Searching, so not encrypted: no enclave check is offered for it.
    expect(screen.queryByRole('button', { name: /בדיקת ההצפנה/ })).not.toBeInTheDocument();
  });

  const ppqList = async () => [
    { id: 'private/vision', name: 'Vision', kind: 'text' as const, privacy: 'private' as const, uncensored: false, tee: false, e2ee: false, webSearch: true, vision: true, functionCalling: false, maxImages: 3, price: null },
  ];
  const both: Services['listModels'] = async (provider) => (provider === 'payperq' ? ppqList() : list());

  it("follows the pick: its provider's key, its model, files; and says not set up once that key is gone", async () => {
    const apiKeys = { venice: 'sk-venice', payperq: 'sk-ppq' };
    const { requests } = open({ settings: { parentUse: true }, listModels: both, apiKeys });
    // The parent area's chat model has no model for files: nothing to attach.
    expect(screen.queryByRole('button', { name: 'צירוף קובץ' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^מודל:/ }));
    await userEvent.click(screen.getByRole('tab', { name: 'PayPerQ' }));
    await userEvent.click(await screen.findByRole('button', { name: /private\/vision/ }));
    // The picked model reads pictures: files can be attached now.
    expect(screen.getByRole('button', { name: 'מודל: private/vision, בלי חיפוש ברשת' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'צירוף קובץ' })).toBeInTheDocument();
    await say('שלום');
    await screen.findByText('היי לך!');
    expect(requests[0]).toMatchObject({ provider: 'payperq', model: 'private/vision', apiKey: 'sk-ppq' });
    // The PayPerQ key is taken away (another tab of the site): the chat can't send, and says so.
    apiKeys.payperq = '';
    act(() => void window.dispatchEvent(new Event('storage')));
    expect(await screen.findByText(SETUP_MESSAGE)).toBeInTheDocument();
    expect(sendButton()).toBeDisabled();
  });

  it('lets nothing be picked from a provider without a key', async () => {
    open({ settings: { parentUse: true }, listModels: both, apiKeys: { venice: 'sk-venice', payperq: '' } });
    await userEvent.click(screen.getByRole('button', { name: /^מודל:/ }));
    await userEvent.click(screen.getByRole('tab', { name: 'PayPerQ' }));
    expect(await screen.findByRole('button', { name: /private\/vision/ })).toHaveAttribute('aria-disabled', 'true');
  });

  /** A list for the picker that, once `hang` is set, never comes: only a list kept in memory can then be shown. */
  function stalling() {
    const state = { hang: false };
    const listModels = vi.fn((provider: AiProviderId) => (state.hang ? new Promise<never>(() => undefined) : provider === 'payperq' ? ppqList() : list()));
    return { state, listModels };
  }
  const openPicker = () => userEvent.click(screen.getByRole('button', { name: /^מודל:/ }));
  /** Opens the picker, lets its lists come, closes it, and from then on no list comes. */
  async function loadOnce(state: { hang: boolean }) {
    await openPicker();
    await screen.findByRole('button', { name: /glm-flash/ });
    await userEvent.keyboard('{Escape}');
    state.hang = true;
  }
  const comesBack = () => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
  };

  it('opens again with the list it had, unpickable until the new one comes', async () => {
    const { state, listModels } = stalling();
    open({ settings: { parentUse: true }, listModels });
    await loadOnce(state);
    await openPicker();
    expect(screen.getByRole('button', { name: /glm-flash/ })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByText('טוענים את רשימת המודלים…')).not.toBeInTheDocument();
  });

  const withImages: Services['listModels'] = async (provider) =>
    provider === 'venice'
      ? [...(await list()), { id: 'flux-dev', name: 'Flux', kind: 'image' as const, privacy: 'private' as const, uncensored: false, tee: false, e2ee: false, webSearch: false, vision: false, functionCalling: false, maxImages: 1, price: null }]
      : ppqList();

  it('offers the picker in drawing too, with only image models, and a drawing pick changes only drawing', async () => {
    open({ settings: { parentUse: true, models: { ...SETTINGS.models, draw: '' } }, listModels: withImages });
    await userEvent.click(within(screen.getByRole('group', { name: 'מצב' })).getByRole('button', { name: /ציור/ }));
    // No drawing model in the parent area: not set up, but the model can still be picked here.
    expect(await screen.findByText(SETUP_MESSAGE)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^מודל:/ }));
    const sheet = screen.getByRole('dialog', { name: 'מודל לציור בשיחה הזאת' });
    expect(within(sheet).queryByRole('tab')).not.toBeInTheDocument();
    await userEvent.click(await within(sheet).findByRole('button', { name: /flux-dev/ }));
    expect(screen.getByRole('button', { name: 'מודל: flux-dev, בלי חיפוש ברשת' })).toBeInTheDocument();
    expect(screen.queryByText(SETUP_MESSAGE)).not.toBeInTheDocument();
    // Back in chat, the parent area's chat model still answers.
    await userEvent.click(screen.getByRole('button', { name: 'ציור' }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'במה להשתמש עכשיו?' })).getByRole('button', { name: /שיחה/ }));
    expect(screen.getByRole('button', { name: 'מודל: model-chat, בלי חיפוש ברשת' })).toBeInTheDocument();
  });

  it('offers the tools mode a pick of its own, from models that can use tools, and says when no tool is on', async () => {
    const toolsList: Services['listModels'] = async (provider) =>
      provider === 'venice'
        ? [...(await list()), { id: 'qwen-tools', name: 'Qwen', kind: 'text' as const, privacy: 'private' as const, uncensored: false, tee: false, e2ee: false, webSearch: true, vision: false, functionCalling: true, maxImages: 1, price: null }]
        : ppqList();
    open({ settings: { parentUse: true }, listModels: toolsList });
    await userEvent.click(within(screen.getByRole('group', { name: 'מצב' })).getByRole('button', { name: /כלים/ }));
    await userEvent.click(screen.getByRole('button', { name: /^מודל:/ }));
    const sheet = screen.getByRole('dialog', { name: 'מודל לכלים בשיחה הזאת' });
    // No web search from the tools mode; the chat's memory switch is offered there too.
    expect(within(sheet).queryByRole('group', { name: 'חיפוש ברשת' })).not.toBeInTheDocument();
    expect(within(sheet).getByRole('group', { name: 'זיכרון' })).toBeInTheDocument();
    // glm-flash can't use tools (and is tagged E2EE): not offered here.
    await within(sheet).findByRole('button', { name: /qwen-tools/ });
    expect(within(sheet).queryByRole('button', { name: /glm-flash/ })).not.toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('button', { name: /qwen-tools/ }));
    expect(screen.getByRole('button', { name: 'מודל: qwen-tools, בלי חיפוש ברשת' })).toBeInTheDocument();
    // No tool is turned on in the parent area: a parent's own chat says why it can't send.
    expect(screen.getByText('אין כלים פעילים. מפעילים אותם באזור ההורים.')).toBeInTheDocument();
    // Chat keeps the parent area's model.
    await userEvent.click(screen.getByRole('button', { name: 'כלים' }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'במה להשתמש עכשיו?' })).getByRole('button', { name: /שיחה/ }));
    expect(screen.getByRole('button', { name: 'מודל: model-chat, בלי חיפוש ברשת' })).toBeInTheDocument();
  });

  it('keeps no list once the app has changed hands', async () => {
    const settings: Partial<Settings> = { parentUse: true };
    const { state, listModels } = stalling();
    open({ settings, listModels });
    await loadOnce(state);
    // Her use, then a parent's own again, each read as the app comes back to the screen.
    delete settings.parentUse;
    comesBack();
    settings.parentUse = true;
    comesBack();
    await openPicker();
    expect(screen.getByText('טוענים את רשימת המודלים…')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /glm-flash/ })).not.toBeInTheDocument();
  });

  it('keeps no list once another tab of the site changed the settings or a key', async () => {
    const { state, listModels } = stalling();
    open({ settings: { parentUse: true }, listModels });
    await loadOnce(state);
    act(() => void window.dispatchEvent(new Event('storage')));
    await openPicker();
    expect(screen.getByText('טוענים את רשימת המודלים…')).toBeInTheDocument();
  });

  it('keeps no list once the parent area has closed', async () => {
    const { state, listModels } = stalling();
    open({ settings: { parentUse: true }, listModels });
    await loadOnce(state);
    await userEvent.click(screen.getByRole('button', { name: 'השיחות שלי' }));
    await userEvent.click(screen.getByRole('button', { name: 'אזור הורים' }));
    await userEvent.click(screen.getByRole('button', { name: 'סיום' }));
    await openPicker();
    expect(screen.getByText('טוענים את רשימת המודלים…')).toBeInTheDocument();
  });

  it("can't be opened while an answer is being written, when a pick can't change", async () => {
    open({ settings: { parentUse: true }, listModels: list, send: hangsAfter('חצי') });
    await say('שלום');
    await screen.findByText('חצי');
    expect(screen.getByRole('button', { name: /^מודל:/ })).toBeDisabled();
  });

  it('closes when an answer starts while it is open (the re-ask of a cut answer), with focus on the stop button', async () => {
    const cut: { fail?: () => void } = {};
    let calls = 0;
    const send: Send = (request) => {
      calls += 1;
      if (calls === 1) return new Promise((_, reject) => (cut.fail = () => reject(new AiError('network'))));
      // The re-ask: written until the test ends.
      return hangsAfter('שוב')(request);
    };
    open({ settings: { parentUse: true }, listModels: list, send });
    await say('שלום');
    // The app leaves the screen and the phone cuts the call; the re-ask waits for the app to be back.
    const visibility = (state: 'hidden' | 'visible') => {
      Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
    };
    visibility('hidden');
    await act(async () => cut.fail?.());
    await waitFor(() => expect(screen.getByRole('button', { name: /^מודל:/ })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: /^מודל:/ }));
    expect(screen.getByRole('dialog', { name: 'מודל לשיחה הזאת' })).toBeInTheDocument();
    visibility('visible');
    await screen.findByText('שוב');
    expect(screen.queryByRole('dialog', { name: 'מודל לשיחה הזאת' })).not.toBeInTheDocument();
    // The model button is disabled now, so focus goes to the stop button, not to the page.
    expect(screen.getByRole('button', { name: 'עצירה' })).toHaveFocus();
  });

  it("is offered in drawing too, showing the parent area's drawing model until one is picked", async () => {
    open({ settings: { parentUse: true }, listModels: list });
    // The drawing card of the opening screen.
    await userEvent.click(screen.getByRole('button', { name: /^ציור/ }));
    expect(screen.getByRole('button', { name: 'מודל: model-draw, בלי חיפוש ברשת' })).toBeInTheDocument();
  });

  it('is not offered in drawing for her', async () => {
    open({ listModels: list });
    await userEvent.click(screen.getByRole('button', { name: /^ציור/ }));
    expect(screen.queryByRole('button', { name: /מודל:/ })).not.toBeInTheDocument();
    expect(screen.getByText('model-draw')).toBeInTheDocument();
  });
});
