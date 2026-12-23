import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { AiError, type ChatResult } from '../../packages/llm-providers/src/providers';
import { sendChat, type ChatRequest } from '../ai/send';
import { encodeChat, readBackup, backupHead } from '../core/backup';
import { MAX_SKILL_NAME_CHARS, sanitizeChat, type Chat } from '../core/chat';
import { ParentArea } from '../ui/ParentArea';
import { SKILL_GONE_MESSAGE } from '../ui/Composer';
import { DEFAULT_SETTINGS, MAX_SKILLS, sanitizeSettings, instructionsFor, skillFor, type Settings, type Skill } from '../storage/settings';
import { fakeParent } from '../test/fakeParent';
import { memoryStore } from '../test/memoryStore';
import { App, readSetup } from './App';
import { useChat, type Services } from './useChat';

/*
 * A parent's skills: instructions attached to one of their own chats, sent with its calls only in
 * a parent's own use, after what was written for a parent. Never with her messages, never on her screen.
 */

const TRIP: Skill = { id: 'skill-trip', name: 'Trip planner', description: 'Plans a day out', body: 'SKILL-BODY: plan trips step by step.' };
const NOTES: Skill = { id: 'skill-notes', name: 'סיכום', description: '', body: 'SKILL-NOTES: summarise.' };

function setUp(parentUse: boolean, initial: Chat[] = []) {
  const store = memoryStore(initial);
  const requests: ChatRequest[] = [];
  let id = 0;
  const hands = {
    settings: {
      provider: 'venice',
      models: { chat: 'chat-model', search: 'search-model', math: 'chat-model', draw: 'draw-model', tools: '' },
      systemPrompt: 'KID-PROMPT',
      parentSystemPrompt: 'PARENT-PROMPT',
      childName: '',
      dailyLimit: null,
      skills: [TRIP, NOTES],
      ...(parentUse ? { parentUse: true } : {}),
    } as Settings,
  };
  const services: Services = {
    store,
    loadSettings: () => hands.settings,
    loadApiKey: () => 'sk-test',
    sendChat: async (request): Promise<ChatResult> => {
      requests.push(request);
      request.onDelta('answer');
      return { text: 'answer', finishReason: 'stop' };
    },
    prepareAttachment: () => Promise.reject(new Error('no files here')),
    generateImage: async () => ({ type: 'image/png', bytes: new Uint8Array([1, 2, 3]).buffer }),
    sentToday: () => 0,
    countMessage: () => true,
    now: () => 1_700_000_000_000 + id,
    newId: () => `id-${++id}`,
    copyText: async () => undefined,
  };
  return { services, store, requests, hands };
}

function hookOf(parentUse: boolean, initial: Chat[] = []) {
  const phone = setUp(parentUse, initial);
  const hook = renderHook(() => useChat(phone.services));
  return { ...phone, hook };
}

async function sendText(hook: ReturnType<typeof hookOf>['hook'], text: string) {
  act(() => {
    expect(hook.result.current.send(text)).toBe(true);
  });
  await waitFor(() => expect(hook.result.current.writing).toBe(false));
}

describe('skillFor and instructionsFor', () => {
  const settings = { ...setUp(true).hands.settings };

  it("gives the skill only in a parent's own use, on a parent's own chat, while the settings hold it", () => {
    expect(skillFor(settings, { parentUse: true, skillId: TRIP.id })).toEqual(TRIP);
    expect(skillFor(settings, { skillId: TRIP.id })).toBeUndefined();
    expect(skillFor({ ...settings, parentUse: undefined }, { parentUse: true, skillId: TRIP.id })).toBeUndefined();
    expect(skillFor(settings, { parentUse: true, skillId: 'gone' })).toBeUndefined();
    expect(skillFor(settings, { parentUse: true })).toBeUndefined();
  });

  it("puts the skill's text with a parent's instructions, and never with hers", () => {
    expect(instructionsFor(settings, { parentUse: true, skillId: TRIP.id })).toEqual({ kidUse: false, systemPrompt: '', parentSystemPrompt: 'PARENT-PROMPT', skillPrompt: TRIP.body });
    expect(instructionsFor(settings, { skillId: TRIP.id })).toEqual({ kidUse: false, systemPrompt: '', parentSystemPrompt: 'PARENT-PROMPT' });
    expect(JSON.stringify(instructionsFor({ ...settings, parentUse: undefined }, { parentUse: true, skillId: TRIP.id }))).not.toContain('SKILL-BODY');
  });
});

describe('sendChat and a skill', () => {
  async function systemOf(request: Partial<ChatRequest>): Promise<string> {
    let system = '';
    await sendChat({
      signal: new AbortController().signal,
      provider: 'venice',
      model: 'm',
      systemPrompt: 'KID-PROMPT',
      messages: [{ role: 'user', content: 'hi' }],
      apiKey: 'sk-test',
      onDelta: () => undefined,
      fetch: async (_url, init) => {
        system = (JSON.parse(String(init?.body)) as { messages: { role: string; content: string }[] }).messages[0].content;
        return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      },
      ...request,
    });
    return system;
  }

  it("sends the skill after the parent's instructions, in a parent's own use", async () => {
    const system = await systemOf({ kidUse: false, parentSystemPrompt: 'PARENT-PROMPT', skillPrompt: 'SKILL-BODY' });
    expect(system).toContain('PARENT-PROMPT\n\nSKILL-BODY');
    expect(system).not.toContain('KID-PROMPT');
  });

  it('drops the skill from a call for a child, whatever the caller gave', async () => {
    const system = await systemOf({ skillPrompt: 'SKILL-BODY', parentSystemPrompt: 'PARENT-PROMPT' });
    expect(system).toContain('KID-PROMPT');
    expect(system).not.toContain('SKILL-BODY');
    expect(system).not.toContain('PARENT-PROMPT');
  });
});

describe('a skill on a chat', () => {
  it("is attached in a parent's own chat, sent with every call, and its name kept under the answer", async () => {
    const { hook, requests } = hookOf(true);
    let done = false;
    act(() => {
      done = hook.result.current.setSkill(TRIP.id);
    });
    expect(done).toBe(true);
    expect(hook.result.current.chat.skillId).toBe(TRIP.id);
    await sendText(hook, 'plan Saturday');
    expect(requests[0]).toMatchObject({ kidUse: false, parentSystemPrompt: 'PARENT-PROMPT', skillPrompt: TRIP.body });
    expect(hook.result.current.chat.messages[1].skillName).toBe(TRIP.name);
    // "Try again" reads it again.
    act(() => hook.result.current.retry());
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1].skillPrompt).toBe(TRIP.body);
  });

  it('is read from the settings at every call: changed text goes, a deleted skill sends nothing', async () => {
    const { hook, requests, hands } = hookOf(true);
    act(() => void hook.result.current.setSkill(TRIP.id));
    hands.settings = { ...hands.settings, skills: [{ ...TRIP, body: 'NEW-BODY' }] };
    await sendText(hook, 'one');
    expect(requests[0].skillPrompt).toBe('NEW-BODY');
    hands.settings = { ...hands.settings, skills: [NOTES] };
    await sendText(hook, 'two');
    expect(requests[1].skillPrompt).toBeUndefined();
    expect(hook.result.current.chat.messages[3].skillName).toBeUndefined();
  });

  it('is refused in her use, on her chats, for an id the settings do not hold, and while an answer is written', () => {
    expect(hookOf(false).hook.result.current.setSkill(TRIP.id)).toBe(false);
    const { hook } = hookOf(true);
    expect(hook.result.current.setSkill('unknown')).toBe(false);
    const hers: Chat = { id: 'hers', title: 'x', mode: 'chat', createdAt: 1, updatedAt: 1, messages: [] };
    const other = hookOf(true, [hers]);
    act(() => void other.hook.result.current.openChat('hers'));
    return waitFor(() => expect(other.hook.result.current.chat.id).toBe('hers')).then(() => {
      expect(other.hook.result.current.setSkill(TRIP.id)).toBe(false);
      expect(other.hook.result.current.chat.skillId).toBeUndefined();
    });
  });

  it('never goes with her messages, even when her settings hold skills', async () => {
    const { hook, requests } = hookOf(false);
    await sendText(hook, 'hello');
    expect(requests[0].skillPrompt).toBeUndefined();
    expect(JSON.stringify(requests[0])).not.toContain('SKILL-BODY');
  });

  it('never goes with a picture request, and a new chat starts with none', async () => {
    const { hook, requests } = hookOf(true);
    act(() => void hook.result.current.setSkill(TRIP.id));
    act(() => hook.result.current.setMode('draw'));
    await sendText(hook, 'a cat');
    expect(requests).toHaveLength(0);
    expect(hook.result.current.chat.messages[1].skillName).toBeUndefined();
    act(() => hook.result.current.startNewChat());
    expect(hook.result.current.chat.skillId).toBeUndefined();
  });

  it('is saved with a chat that is on the phone, and taken away with null', async () => {
    const { hook, store } = hookOf(true);
    await sendText(hook, 'hello');
    act(() => void hook.result.current.setSkill(TRIP.id));
    await waitFor(async () => expect((await store.get(hook.result.current.chat.id))?.skillId).toBe(TRIP.id));
    act(() => void hook.result.current.setSkill(null));
    await waitFor(async () => expect((await store.get(hook.result.current.chat.id))?.skillId).toBeUndefined());
  });
});

describe('the skill button and sheet', () => {
  it("shows in a parent's own chat, attaches a skill, and shows its chip; removing it moves focus to the button", async () => {
    const user = userEvent.setup();
    const phone = setUp(true);
    render(<App services={phone.services} parent={fakeParent().parent} />);
    await user.click(screen.getByRole('button', { name: 'מיומנות' }));
    const sheet = screen.getByRole('dialog', { name: 'בחירת מיומנות' });
    expect(document.querySelector('.screen-content')).toHaveAttribute('inert');
    expect(within(sheet).getByRole('button', { name: /בלי מיומנות/ })).toHaveAttribute('aria-pressed', 'true');
    expect(within(sheet).queryByText(/SKILL-BODY/)).not.toBeInTheDocument();
    await user.click(within(sheet).getByRole('button', { name: /Trip planner/ }));
    expect(screen.queryByRole('dialog', { name: 'בחירת מיומנות' })).not.toBeInTheDocument();
    // Focus is back on the skill button, and the screen behind the sheet was inert while it was open.
    expect(screen.getByRole('button', { name: 'מיומנות' })).toHaveFocus();
    const remove = screen.getByRole('button', { name: 'הסרת המיומנות Trip planner' });
    await user.click(remove);
    expect(screen.queryByRole('button', { name: /הסרת המיומנות/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'מיומנות' })).toHaveFocus();
  });

  it('is not there in her use: no button, no skill name on her screen', () => {
    const phone = setUp(false);
    render(<App services={phone.services} parent={fakeParent().parent} />);
    expect(screen.queryByRole('button', { name: 'מיומנות' })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('Trip planner');
  });

  it('is not there with no skill written', () => {
    const phone = setUp(true);
    phone.hands.settings = { ...phone.hands.settings, skills: undefined };
    render(<App services={phone.services} parent={fakeParent().parent} />);
    expect(screen.queryByRole('button', { name: 'מיומנות' })).not.toBeInTheDocument();
  });

  it('closes when the app changes hands, and nothing of it stays on her screen', async () => {
    const user = userEvent.setup();
    const phone = setUp(true);
    render(<App services={phone.services} parent={fakeParent().parent} />);
    await user.click(screen.getByRole('button', { name: 'מיומנות' }));
    expect(screen.getByRole('dialog', { name: 'בחירת מיומנות' })).toBeInTheDocument();
    phone.hands.settings = { ...phone.hands.settings, parentUse: undefined };
    act(() => void window.dispatchEvent(new Event('storage')));
    expect(screen.queryByRole('dialog', { name: 'בחירת מיומנות' })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('Trip planner');
  });

  it('says so on the chip of a skill that was deleted', async () => {
    const user = userEvent.setup();
    const phone = setUp(true);
    render(<App services={phone.services} parent={fakeParent().parent} />);
    await user.click(screen.getByRole('button', { name: 'מיומנות' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Trip planner/ }));
    phone.hands.settings = { ...phone.hands.settings, skills: [NOTES] };
    act(() => void window.dispatchEvent(new Event('storage')));
    expect(screen.getByText(SKILL_GONE_MESSAGE)).toBeInTheDocument();
  });
});

describe('skills as they are stored', () => {
  it('keeps skills with an id, a name and instructions, each id once, names and descriptions on one line', () => {
    const settings = sanitizeSettings({
      ...DEFAULT_SETTINGS,
      skills: [
        { id: 'a-1', name: '  Two\nlines  ', description: 'one\ntwo', body: 'BODY', extra: 'dropped' },
        { id: 'a-1', name: 'Again', description: '', body: 'BODY' },
        { id: 'bad id!', name: 'Bad', description: '', body: 'BODY' },
        { id: 'b-2', name: '', description: '', body: 'BODY' },
        { id: 'c-3', name: 'No body', description: '', body: '   ' },
        { id: 'd-4', name: 'x'.repeat(100), description: 'y'.repeat(300), body: 'BODY' },
        'not a skill',
      ],
    });
    expect(settings.skills).toEqual([
      { id: 'a-1', name: 'Two lines', description: 'one two', body: 'BODY' },
      { id: 'd-4', name: 'x'.repeat(MAX_SKILL_NAME_CHARS), description: 'y'.repeat(120), body: 'BODY' },
    ]);
    expect(sanitizeSettings({ ...DEFAULT_SETTINGS, skills: [] }).skills).toBeUndefined();
    const many = Array.from({ length: MAX_SKILLS + 5 }, (_, i) => ({ id: `s-${i}`, name: `n${i}`, description: '', body: 'b' }));
    expect(sanitizeSettings({ ...DEFAULT_SETTINGS, skills: many }).skills).toHaveLength(MAX_SKILLS);
  });

  it("keeps a skill's id only on a parent's own chat, and its name only on a parent's own answers", () => {
    const raw = {
      id: 'c',
      title: 't',
      mode: 'chat',
      createdAt: 1,
      updatedAt: 1,
      skillId: TRIP.id,
      messages: [
        { id: 'm1', role: 'user', text: 'q', at: 1, mode: 'chat', skillName: 'mine' },
        { id: 'm2', role: 'assistant', text: 'a', at: 2, mode: 'chat', skillName: 'Trip planner' },
      ],
    };
    const hers = sanitizeChat(raw);
    expect(hers?.skillId).toBeUndefined();
    expect(hers?.messages.some((m) => m.skillName)).toBe(false);
    const parents = sanitizeChat({ ...raw, parentUse: true });
    expect(parents?.skillId).toBe(TRIP.id);
    expect(parents?.messages[0].skillName).toBeUndefined();
    expect(parents?.messages[1].skillName).toBe('Trip planner');
    expect(sanitizeChat({ ...raw, parentUse: true, skillId: 'not an id!' })?.skillId).toBeUndefined();
  });

  it('writes no skill into a backup, and an import brings none', async () => {
    const chat: Chat = {
      id: 'c',
      title: 't',
      mode: 'chat',
      createdAt: 1,
      updatedAt: 1,
      parentUse: true,
      skillId: TRIP.id,
      messages: [
        { id: 'm1', role: 'user', text: 'q', at: 1, mode: 'chat' },
        { id: 'm2', role: 'assistant', text: 'a', at: 2, mode: 'chat', skillName: 'Trip planner' },
      ],
    };
    const parts = encodeChat(chat);
    const text = new TextDecoder().decode(new Uint8Array(parts[0]));
    expect(text).not.toContain(TRIP.id);
    expect(text).not.toContain('Trip planner');
    // A file someone wrote by hand, with a skill in it.
    const json = new TextEncoder().encode(JSON.stringify(chat));
    const length = new Uint8Array(4);
    new DataView(length.buffer).setUint32(0, json.byteLength);
    const read: (Chat | null)[] = [];
    await readBackup(new Blob([backupHead(), length, json]), async (record) => void read.push(record));
    expect(read[0]?.id).toBe('c');
    expect(read[0]?.parentUse).toBe(true);
    expect(read[0]?.skillId).toBeUndefined();
    expect(read[0]?.messages[1].skillName).toBeUndefined();
  });
});

describe('the skills card in the parent area', () => {
  async function openArea(settings: Settings) {
    const { parent, phone } = fakeParent({ pin: '2468', settings });
    render(<ParentArea parent={parent} onClose={() => undefined} onChatsDeleted={() => undefined} />);
    await userEvent.type(screen.getByLabelText('קוד הורים'), '2468');
    await userEvent.click(screen.getByRole('button', { name: 'כניסה' }));
    await screen.findByRole('heading', { name: 'מיומנויות' });
    return phone;
  }

  it('adds a skill, saves it with "שמירה", and refuses to save one without a name or instructions', async () => {
    const user = userEvent.setup();
    const phone = await openArea({ ...DEFAULT_SETTINGS, models: { ...DEFAULT_SETTINGS.models } });
    await user.click(screen.getByRole('button', { name: 'הוספת מיומנות' }));
    await user.type(screen.getByLabelText('שם'), 'Trip planner');
    await user.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(screen.getByText('לא נשמר: לכל מיומנות צריך שם והנחיות.')).toBeInTheDocument();
    expect(phone.settings.skills).toBeUndefined();
    // The field that is missing is marked, says so, and has focus.
    const body = screen.getByLabelText('ההנחיות');
    expect(body).toHaveFocus();
    expect(body).toBeInvalid();
    expect(body).toHaveAccessibleDescription('חסרות הנחיות למיומנות.');
    expect(screen.getByLabelText('שם')).not.toBeInvalid();
    await user.type(body, 'Plan trips.');
    expect(body).not.toBeInvalid();
    await user.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(phone.settings.skills).toEqual([expect.objectContaining({ name: 'Trip planner', body: 'Plan trips.' })]);
  });

  it('points to the first skill that misses something, not to a new one added since', async () => {
    const user = userEvent.setup();
    await openArea({ ...DEFAULT_SETTINGS, models: { ...DEFAULT_SETTINGS.models }, skills: [TRIP, NOTES] });
    await user.clear(screen.getAllByLabelText('שם')[1]);
    await user.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(screen.getAllByLabelText('שם')[1]).toHaveFocus();
    expect(screen.getAllByLabelText('שם')[1]).toHaveAccessibleDescription('חסר שם למיומנות.');
    await user.click(screen.getByRole('button', { name: 'הוספת מיומנות' }));
    expect(screen.getAllByLabelText('שם')[2]).not.toBeInvalid();
  });

  it('asks before it deletes a written skill, and deletes an empty one at once', async () => {
    const user = userEvent.setup();
    await openArea({ ...DEFAULT_SETTINGS, models: { ...DEFAULT_SETTINGS.models }, skills: [TRIP] });
    const button = screen.getByRole('button', { name: 'מחיקת המיומנות 1' });
    await user.click(button);
    expect(screen.getByText(/למחוק את מיומנות 1/)).toHaveFocus();
    // Asked again while the question is open: focus goes back to it.
    await user.click(button);
    expect(screen.getByText(/למחוק את מיומנות 1/)).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByText(/למחוק את מיומנות 1/)).toBeNull();
    expect(button).toHaveFocus();
    await user.click(button);
    await user.click(screen.getByRole('button', { name: 'ביטול' }));
    expect(screen.getByLabelText('שם')).toHaveValue('Trip planner');

    await user.click(screen.getByRole('button', { name: 'הוספת מיומנות' }));
    await user.click(screen.getByRole('button', { name: 'מחיקת המיומנות 2' }));
    expect(screen.getAllByLabelText('שם')).toHaveLength(1);
    await waitFor(() => expect(screen.getByRole('button', { name: 'הוספת מיומנות' })).toHaveFocus());
  });

  it('deletes a skill', async () => {
    const user = userEvent.setup();
    const phone = await openArea({ ...DEFAULT_SETTINGS, models: { ...DEFAULT_SETTINGS.models }, skills: [TRIP] });
    expect(screen.getByLabelText('שם')).toHaveValue('Trip planner');
    await user.click(screen.getByRole('button', { name: 'מחיקת המיומנות 1' }));
    // "שמירה" doesn't answer the question: it refuses and goes back to it.
    await user.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(screen.getByText('לא נשמר: צריך קודם לענות על השאלה הפתוחה.')).toBeInTheDocument();
    expect(screen.getByText(/למחוק את מיומנות 1/)).toHaveFocus();
    expect(phone.settings.skills).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'כן, למחוק' }));
    await user.click(screen.getByRole('button', { name: 'שמירה' }));
    expect(phone.settings.skills).toBeUndefined();
  });
});

describe('a skill in the less common paths', () => {
  function show(state: 'hidden' | 'visible') {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
  }

  /** The first call is cut as the app leaves the screen; every later one answers. */
  function cutFirst(phone: ReturnType<typeof setUp>) {
    let first = true;
    phone.services.sendChat = async (request) => {
      phone.requests.push(request);
      if (first) {
        first = false;
        show('hidden');
        throw new AiError('network');
      }
      request.onDelta('answer');
      return { text: 'answer', finishReason: 'stop' };
    };
  }

  it('asks again after a cut answer with the skill as the settings hold it then', async () => {
    const phone = setUp(true);
    cutFirst(phone);
    const hook = renderHook(() => useChat(phone.services));
    act(() => void hook.result.current.setSkill(TRIP.id));
    act(() => void hook.result.current.send('plan'));
    await waitFor(() => expect(phone.requests).toHaveLength(1));
    phone.hands.settings = { ...phone.hands.settings, skills: [{ ...TRIP, body: 'CHANGED-BODY' }] };
    show('visible');
    await waitFor(() => expect(phone.requests).toHaveLength(2));
    expect(phone.requests[1].skillPrompt).toBe('CHANGED-BODY');
  });

  it('never asks again once the app was handed to her, so no call of hers carries the skill', async () => {
    const phone = setUp(true);
    cutFirst(phone);
    const hook = renderHook(() => useChat(phone.services));
    act(() => void hook.result.current.setSkill(TRIP.id));
    act(() => void hook.result.current.send('plan'));
    await waitFor(() => expect(phone.requests).toHaveLength(1));
    phone.hands.settings = { ...phone.hands.settings, parentUse: undefined };
    show('visible');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(phone.requests).toHaveLength(1);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });

  it('stays in memory in an incognito chat, and a save keeps it', async () => {
    const { hook, store, requests } = hookOf(true);
    act(() => void hook.result.current.startIncognitoChat());
    act(() => void hook.result.current.setSkill(TRIP.id));
    await sendText(hook, 'secret');
    expect(requests[0].skillPrompt).toBe(TRIP.body);
    expect(await store.list()).toHaveLength(0);
    let saved = false;
    await act(async () => {
      saved = await hook.result.current.saveIncognito();
    });
    expect(saved).toBe(true);
    expect((await store.get(hook.result.current.chat.id))?.skillId).toBe(TRIP.id);
  });

  it("gives the chat screen no skill's instructions, and in her use no skills at all", () => {
    const parents = setUp(true);
    const shown = readSetup(parents.services).settings.skills ?? [];
    expect(shown.map((skill) => skill.name)).toEqual([TRIP.name, NOTES.name]);
    expect(shown.every((skill) => skill.body === '')).toBe(true);
    expect(readSetup(setUp(false).services).settings.skills).toBeUndefined();
  });
});
