import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { AiError } from '../../packages/llm-providers/src/providers';
import type { ChatAnswer, ChatRequest } from '../ai/send';
import type { ToolSpec } from '../../packages/llm-providers/src/tools';
import { SETUP_MESSAGE } from '../core/kidMessages';
import type { Settings } from '../storage/settings';
import { fakeParent } from '../test/fakeParent';
import { memoryStore } from '../test/memoryStore';
import { App } from './App';
import type { Services } from './useChat';

const SERVER = 'https://transit-mcp.foondy.uk/mcp';
const SCHEMA = { type: 'object', properties: { query: { type: 'string' } } };
const GEOCODE: ToolSpec = { name: 'geocode', description: 'Find a place', parameters: SCHEMA };
const DIRECTIONS: ToolSpec = { name: 'directions', description: 'Routes', parameters: SCHEMA };

const SETTINGS: Settings = {
  provider: 'venice',
  models: { chat: 'chat-model', search: '', math: '', draw: '', tools: 'tool-model' },
  systemPrompt: '',
  childName: '',
  dailyLimit: null,
  functionCalling: ['tool-model'],
  toolServers: [{ url: SERVER, token: 'tok', tools: [GEOCODE, DIRECTIONS], on: ['geocode', 'directions'], audience: 'kid' }],
};

/** What the provider and the tools did for one answer: a geocode, then the answer. */
const WITH_TOOLS: ChatAnswer = {
  text: 'יוצאים מחיפה מרכז השמונה.',
  finishReason: 'stop',
  toolTurns: [
    { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'geocode', arguments: '{"query":"השמונה"}' }] },
    { role: 'tool', toolCallId: 'c1', content: 'תחנת רכבת חיפה מרכז השמונה' },
  ],
  toolProblems: ['directions: timeout'],
};

function openApp(settings: Settings = SETTINGS, answer: ChatAnswer = WITH_TOOLS) {
  const requests: ChatRequest[] = [];
  const problems: string[][] = [];
  const logged: unknown[] = [];
  const store = memoryStore();
  let id = 0;
  const services: Services = {
    store,
    loadSettings: () => settings,
    loadApiKey: () => 'sk-test',
    sendChat: async (request) => {
      requests.push(request);
      request.onToolCall?.({ server: SERVER, name: 'geocode', args: { query: 'השמונה' } })({ outcome: 'answered', result: 'חיפה' });
      request.onDelta(answer.text);
      return answer;
    },
    noteToolProblems: (list) => problems.push([...list]),
    logToolCall: (call, parentUse) => {
      logged.push([call.name, parentUse]);
      return (end) => logged.push(end.outcome);
    },
    prepareAttachment: () => Promise.reject(new Error('no files in this test')),
    generateImage: () => Promise.reject(new Error('no drawing in this test')),
    sentToday: () => 0,
    countMessage: () => true,
    now: () => 1_700_000_000_000 + id,
    newId: () => `id-${++id}`,
    copyText: async () => undefined,
  };
  render(<App services={services} parent={fakeParent().parent} />);
  return { requests, problems, store, logged };
}

const pick = (name: RegExp) => userEvent.click(within(screen.getByRole('group', { name: 'מצב' })).getByRole('button', { name }));

async function say(text: string, answer = 'יוצאים מחיפה מרכז השמונה.') {
  await userEvent.type(screen.getByLabelText('הודעה'), text);
  await userEvent.click(screen.getByRole('button', { name: 'שליחה' }));
  await waitFor(() => expect(screen.getAllByText(answer).length).toBeGreaterThan(0));
}

describe('the tools mode', () => {
  it("offers the tools that are on, with the tools mode's model, and keeps what they said with the answer", async () => {
    const { requests, problems, store } = openApp();
    await pick(/כלים/);
    await say('איך מגיעים מהשמונה להגנה?');
    expect(requests[0].model).toBe('tool-model');
    expect(requests[0].tools).toEqual([
      { server: SERVER, token: 'tok', spec: GEOCODE },
      { server: SERVER, token: 'tok', spec: DIRECTIONS },
    ]);
    expect(requests[0].webSearch).toBe(false);
    // Under the answer: the mode, the model and the tools it used.
    expect(screen.getByText(/^כלים ·/).textContent).toMatch(/^כלים · tool-model · geocode · /);
    // Why a tool failed goes to the parent area's memory, never into the chat.
    expect(problems).toEqual([['directions: timeout']]);

    await waitFor(() => expect([...store.chats.values()][0]?.messages[1]?.toolTurns).toBeDefined());
    const saved = [...store.chats.values()][0];
    expect(saved.messages[1].toolTurns).toEqual([{ text: '', calls: [{ id: 'c1', name: 'geocode', arguments: '{"query":"השמונה"}' }], results: ['תחנת רכבת חיפה מרכז השמונה'] }]);
    expect(JSON.stringify(saved)).not.toContain('directions: timeout');
  });

  it('sends what the tools said again with a follow-up', async () => {
    const { requests } = openApp();
    await pick(/כלים/);
    await say('איך מגיעים?');
    await say('ומה הרכבת הבאה?');
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1].messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant', 'user']);
    expect(requests[1].messages[2]).toEqual({ role: 'tool', toolCallId: 'c1', content: 'תחנת רכבת חיפה מרכז השמונה' });
  });

  it("writes down each call with whose use it was, but none of an incognito chat's", async () => {
    const hers = openApp();
    await pick(/כלים/);
    await say('איך מגיעים?');
    expect(hers.logged).toEqual([['geocode', false], 'answered']);
    cleanup();

    const parents = openApp({ ...SETTINGS, parentUse: true });
    await pick(/כלים/);
    await say('איך מגיעים?');
    expect(parents.logged).toEqual([['geocode', true], 'answered']);
    cleanup();

    const incognito = openApp({ ...SETTINGS, parentUse: true });
    await userEvent.click(screen.getByRole('button', { name: 'שיחה בסתר' }));
    await pick(/כלים/);
    await say('איך מגיעים?');
    expect(incognito.requests).toHaveLength(1);
    expect(incognito.logged).toEqual([]);
  });

  it('never offers tools in another mode', async () => {
    const { requests } = openApp(SETTINGS, { text: 'שלום', finishReason: 'stop' });
    await say('שלום', 'שלום');
    expect(requests[0].model).toBe('chat-model');
    expect(requests[0]).not.toHaveProperty('tools');
  });

  it('is not ready without a tool that is on, or without a model that can call tools', async () => {
    openApp({ ...SETTINGS, toolServers: [{ url: SERVER, tools: [GEOCODE], on: [] }] });
    await pick(/כלים/);
    expect(screen.getByText(SETUP_MESSAGE)).toBeInTheDocument();
  });

  it("a tools-mode answer she stopped keeps its tied receipt, and the parent's panel says it is of one of the answer's requests", async () => {
    const id = '0123456789abcdef0123456789abcdef';
    const receipt = {
      signatureSent: false,
      sentRequestId: id,
      fields: { v: 3, request_id: id, request_id_source: 'client' as const, issued_at: null, requested_model: 'tool-model', resolved_model: 'tool-model', upstream: 'openrouter.ai', upstream_model: null, served_model: null, route: 'openrouter', provider: 'openrouter', upstream_status: 200, served_status: 200, skipped: [], failed: [], upstream_selects_provider: true },
    };
    let id2 = 0;
    const services: Services = {
      store: memoryStore(),
      loadSettings: () => ({ ...SETTINGS, provider: 'payperq', parentUse: true }),
      loadApiKey: () => 'sk-test',
      sendChat: async (request) => {
        request.onAttestedEncryption?.('sealed-to-attested-ppq-proxy');
        request.onReceipt?.(receipt);
        request.onDelta('חצי תשובה');
        throw new AiError('cancelled');
      },
      prepareAttachment: () => Promise.reject(new Error('no files in this test')),
      generateImage: () => Promise.reject(new Error('no drawing in this test')),
      sentToday: () => 0,
      countMessage: () => true,
      now: () => 1_700_000_000_000 + id2,
      newId: () => `id-${++id2}`,
      copyText: async () => undefined,
    };
    render(<App services={services} parent={fakeParent().parent} />);
    await pick(/כלים/);
    await userEvent.type(screen.getByLabelText('הודעה'), 'מתי הרכבת?');
    await userEvent.click(screen.getByRole('button', { name: 'שליחה' }));
    await userEvent.click(await screen.findByRole('button', { name: 'הקבלה של PayPerQ' }));
    const panel = await screen.findByRole('dialog', { name: 'הקבלה של PayPerQ' });
    expect(panel).toHaveTextContent('התשובה נכתבה במצב הכלים, שבו היא יכולה להישלח בכמה בקשות');
  });
});
