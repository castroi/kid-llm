import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { ChatResult } from '../../packages/llm-providers/src/providers';
import type { ChatRequest } from '../ai/send';
import type { ToolSpec } from '../../packages/llm-providers/src/tools';
import { SETUP_MESSAGE } from '../core/kidMessages';
import { SKILL_NO_TOOLS_MESSAGE, SKILL_TOOLS_ONLY_MESSAGE } from '../ui/Composer';
import type { Settings } from '../storage/settings';
import { fakeParent } from '../test/fakeParent';
import { memoryStore } from '../test/memoryStore';
import { App } from './App';
import { useChat, type Services } from './useChat';

/*
 * Tool servers marked hers or a parent's own, skills that name a parent's servers, and an answer
 * that stops calling tools once the phone changes hands.
 */

const KID = 'https://transit.foondy.uk/mcp';
const NOTES = 'https://notes.foondy.uk/mcp';
const SCHEMA = { type: 'object', properties: { query: { type: 'string' } } };
const GEOCODE: ToolSpec = { name: 'geocode', description: 'Find a place', parameters: SCHEMA };
const READ: ToolSpec = { name: 'read_note', description: 'Reads a note', parameters: SCHEMA };

const SETTINGS: Settings = {
  provider: 'venice',
  models: { chat: 'chat-model', search: '', math: '', draw: '', tools: 'tool-model' },
  systemPrompt: '',
  childName: '',
  dailyLimit: null,
  functionCalling: ['tool-model'],
  toolServers: [
    { url: KID, tools: [GEOCODE], on: ['geocode'], audience: 'kid' },
    { url: NOTES, token: 'notes-token', tools: [READ], on: ['read_note'], audience: 'parent' },
  ],
  skills: [
    { id: 'skill-notes', name: 'Notes', description: 'My notes', body: 'Use my notes.', servers: [NOTES] },
    { id: 'skill-off', name: 'Off', description: '', body: 'x', servers: ['https://empty.foondy.uk/mcp'] },
  ],
};

function services(settings: () => Settings, send?: (request: ChatRequest) => Promise<ChatResult>) {
  const requests: ChatRequest[] = [];
  let id = 0;
  const value: Services = {
    store: memoryStore(),
    loadSettings: settings,
    loadApiKey: () => 'sk-test',
    sendChat: async (request) => {
      requests.push(request);
      if (send) return send(request);
      request.onDelta('תשובה');
      return { text: 'תשובה', finishReason: 'stop' };
    },
    prepareAttachment: () => Promise.reject(new Error('no files here')),
    generateImage: () => Promise.reject(new Error('no drawing here')),
    sentToday: () => 0,
    countMessage: () => true,
    now: () => 1_700_000_000_000 + id,
    newId: () => `id-${++id}`,
    copyText: async () => undefined,
  };
  return { services: value, requests };
}

const pickMode = (name: RegExp) => userEvent.click(within(screen.getByRole('group', { name: 'מצב' })).getByRole('button', { name }));

async function say(text: string) {
  await userEvent.type(screen.getByLabelText('הודעה'), text);
  await userEvent.click(screen.getByRole('button', { name: 'שליחה' }));
}

async function chooseMode(name: RegExp) {
  await userEvent.click(document.querySelector('.composer .mode-chip') as HTMLElement);
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name }));
}

describe('tool servers marked hers or a parent\'s own', () => {
  it('her tools mode is not set up with only a parent\'s server, and her calls never carry one', async () => {
    const parentsOnly: Settings = { ...SETTINGS, toolServers: [SETTINGS.toolServers![1]] };
    const { services: hers } = services(() => parentsOnly);
    const view = render(<App services={hers} parent={fakeParent().parent} />);
    await pickMode(/כלים/);
    expect(screen.getByText(SETUP_MESSAGE)).toBeInTheDocument();
    view.unmount();

    const phone = services(() => SETTINGS);
    render(<App services={phone.services} parent={fakeParent().parent} />);
    await pickMode(/כלים/);
    await say('איך מגיעים?');
    await waitFor(() => expect(phone.requests).toHaveLength(1));
    expect(phone.requests[0].tools?.map((tool) => tool.server)).toEqual([KID]);
  });

  it('a parent\'s own chat gets both marks, narrowed to the skill\'s servers, and the chip says what the skill does where', async () => {
    const phone = services(() => ({ ...SETTINGS, parentUse: true }));
    render(<App services={phone.services} parent={fakeParent().parent} />);
    // In chat, a skill with servers says they work only in the tools mode.
    await userEvent.click(screen.getByRole('button', { name: 'מיומנות' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Notes/ }));
    expect(screen.getByText(SKILL_TOOLS_ONLY_MESSAGE)).toBeInTheDocument();

    await chooseMode(/כלים/);
    expect(screen.queryByText(SKILL_TOOLS_ONLY_MESSAGE)).toBeNull();
    expect(screen.queryByText(SETUP_MESSAGE)).toBeNull();
    await say('מה כתבתי על הטיול?');
    await waitFor(() => expect(phone.requests).toHaveLength(1));
    expect(phone.requests[0].tools).toEqual([{ server: NOTES, token: 'notes-token', spec: READ }]);

    // A skill whose servers offer no tool that is on: the tools mode is not set up, and the chip says why.
    await waitFor(() => expect(screen.getByRole('button', { name: 'מיומנות' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'מיומנות' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Off/ }));
    expect(screen.getByText(SKILL_NO_TOOLS_MESSAGE)).toBeInTheDocument();
    expect(screen.getByText(SETUP_MESSAGE)).toBeInTheDocument();
  });

  it('without a skill, a parent\'s own chat in the tools mode offers the tools of both marks', async () => {
    const phone = services(() => ({ ...SETTINGS, parentUse: true }));
    render(<App services={phone.services} parent={fakeParent().parent} />);
    await chooseMode(/כלים/);
    await say('שאלה');
    await waitFor(() => expect(phone.requests).toHaveLength(1));
    expect(phone.requests[0].tools?.map((tool) => tool.spec.name)).toEqual(['geocode', 'read_note']);
  });
});

describe('an answer when the phone changes hands', () => {
  it('stops calling tools once the stored settings say other hands, even before the screen hears of it', async () => {
    let settings: Settings = { ...SETTINGS, parentUse: true };
    let release: (() => void) | undefined;
    const phone = services(
      () => settings,
      (request) =>
        new Promise((resolve) => {
          release = () => resolve({ text: request.stillSameHands?.() ? 'same' : 'other', finishReason: 'stop' });
        }),
    );
    const hook = renderHook(() => useChat(phone.services));
    act(() => {
      hook.result.current.setMode('tools');
    });
    act(() => {
      expect(hook.result.current.send('שאלה')).toBe(true);
    });
    await waitFor(() => expect(phone.requests).toHaveLength(1));
    expect(phone.requests[0].stillSameHands?.()).toBe(true);
    settings = { ...SETTINGS };
    expect(phone.requests[0].stillSameHands?.()).toBe(false);
    // Back again: the stored value matches, and only the screen's count would tell.
    settings = { ...SETTINGS, parentUse: true };
    expect(phone.requests[0].stillSameHands?.()).toBe(true);
    act(() => hook.result.current.changedHands());
    expect(phone.requests[0].stillSameHands?.()).toBe(false);
    await act(async () => release?.());
  });

  it('reads which tools are offered again during the answer, so a server marked a parent\'s own is not called for her', async () => {
    let settings: Settings = SETTINGS;
    const phone = services(
      () => settings,
      () => new Promise(() => undefined),
    );
    render(<App services={phone.services} parent={fakeParent().parent} />);
    await pickMode(/כלים/);
    await say('איך מגיעים?');
    await waitFor(() => expect(phone.requests).toHaveLength(1));
    const now = phone.requests[0].toolsNow!;
    expect(now().map((tool) => tool.server)).toEqual([KID]);
    settings = { ...SETTINGS, toolServers: SETTINGS.toolServers!.map((server) => ({ ...server, audience: 'parent' as const })) };
    expect(now()).toEqual([]);
  });

  it('gives no tools list to a call outside the tools mode', async () => {
    const phone = services(() => SETTINGS);
    render(<App services={phone.services} parent={fakeParent().parent} />);
    await say('שלום');
    await waitFor(() => expect(phone.requests).toHaveLength(1));
    expect(phone.requests[0]).not.toHaveProperty('toolsNow');
  });

  it('the parent area\'s switch counts as a change of hands at once, while the answer is still being written', async () => {
    const { parent, phone: stored } = fakeParent({ pin: '2468', apiKey: 'sk-test' });
    stored.settings = { ...SETTINGS, parentUse: true };
    const phone = services(
      () => stored.settings,
      () => new Promise(() => undefined),
    );
    render(<App services={phone.services} parent={parent} />);
    await chooseMode(/כלים/);
    await say('שאלה');
    await waitFor(() => expect(phone.requests).toHaveLength(1));
    const same = phone.requests[0].stillSameHands!;
    expect(same()).toBe(true);

    await userEvent.click(screen.getByRole('button', { name: 'השיחות שלי' }));
    await userEvent.click(screen.getByRole('button', { name: 'אזור הורים' }));
    await userEvent.type(screen.getByLabelText('קוד הורים'), '2468');
    await userEvent.click(screen.getByRole('button', { name: 'כניסה' }));
    const box = await screen.findByRole('checkbox', { name: 'האפליקציה בשימוש של ילדה' });
    await userEvent.click(box);
    expect(same()).toBe(false);
    // Switched back before the area closed: still another pair of hands for that answer.
    await userEvent.click(box);
    expect(stored.settings.parentUse).toBe(true);
    expect(same()).toBe(false);
  });

  it('forgetting the setup (a lost code) gives the phone back to her', async () => {
    const { parent, phone: stored } = fakeParent({ apiKey: 'sk-test' });
    stored.settings = { ...SETTINGS, parentUse: true };
    const phone = services(
      () => stored.settings,
      () => new Promise(() => undefined),
    );
    render(<App services={phone.services} parent={parent} />);
    await chooseMode(/כלים/);
    await say('שאלה');
    await waitFor(() => expect(phone.requests).toHaveLength(1));
    const same = phone.requests[0].stillSameHands!;
    expect(same()).toBe(true);
    // No code, yet settings are saved: choosing a new code forgets them first.
    await userEvent.click(screen.getByRole('button', { name: 'השיחות שלי' }));
    await userEvent.click(screen.getByRole('button', { name: 'אזור הורים' }));
    await userEvent.type(screen.getByLabelText('קוד חדש (4 עד 8 ספרות)'), '2468');
    await userEvent.type(screen.getByLabelText('שוב, לאימות'), '2468');
    await userEvent.click(screen.getByRole('button', { name: 'שמירת הקוד' }));
    await screen.findByLabelText('מפתח API');
    expect(stored.settings.parentUse).toBeUndefined();
    expect(same()).toBe(false);
  });
});
