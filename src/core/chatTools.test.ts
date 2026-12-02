import { describe, expect, it } from 'vitest';
import { MAX_TOOL_ARGUMENTS_CHARS, MAX_TOOL_CALLS_PER_REPLY } from '../ai/providers';
import { MAX_TOOL_RESULT_CHARS } from '../ai/tools';
import { MAX_TOOL_TURNS, sanitizeChat, toolNames, toolTurnMessages, toolTurnsFrom, toProviderMessages, type StoredMessage, type ToolTurn } from './chat';

let counter = 0;
function message(role: StoredMessage['role'], text: string, extra: Partial<StoredMessage> = {}): StoredMessage {
  counter += 1;
  return { id: `t${counter}`, role, text, at: 1_000 + counter, mode: 'tools', ...extra };
}

const GEO: ToolTurn = { text: 'רגע. ', calls: [{ id: 'c1', name: 'geocode', arguments: '{"query":"חיפה"}' }], results: ['Haifa Center 32.82,34.99'] };
const ROUTE: ToolTurn = {
  text: '',
  calls: [
    { id: 'c2', name: 'directions', arguments: '{}' },
    { id: 'c3', name: 'geocode', arguments: '{}' },
  ],
  results: ['10:48 line 161', 'Tel Aviv HaHagana'],
};

describe('tool turns', () => {
  it('are taken from what sendChat returns, and sent again in the same shape', () => {
    const flat = [
      { role: 'assistant' as const, content: 'רגע. ', toolCalls: GEO.calls },
      { role: 'tool' as const, toolCallId: 'c1', content: 'Haifa Center 32.82,34.99' },
      { role: 'assistant' as const, content: '', toolCalls: ROUTE.calls },
      { role: 'tool' as const, toolCallId: 'c2', content: '10:48 line 161' },
      { role: 'tool' as const, toolCallId: 'c3', content: 'Tel Aviv HaHagana' },
    ];
    expect(toolTurnsFrom(flat)).toEqual([GEO, ROUTE]);
    expect(toolTurnMessages([GEO, ROUTE])).toEqual(flat);
    expect(toolTurnsFrom(undefined)).toEqual([]);
  });

  it('are dropped whole when they are not rounds of calls with one answer each', () => {
    expect(toolTurnsFrom([{ role: 'tool', toolCallId: 'c1', content: 'orphan' }])).toEqual([]);
    expect(toolTurnsFrom([{ role: 'assistant', content: '', toolCalls: GEO.calls }])).toEqual([]);
    expect(toolTurnsFrom([{ role: 'user', content: 'hi' }])).toEqual([]);
  });

  it('name the tools an answer used, each once', () => {
    expect(toolNames(message('assistant', 'x', { toolTurns: [GEO, ROUTE] }))).toEqual(['geocode', 'directions']);
    expect(toolNames(message('assistant', 'x'))).toEqual([]);
  });
});

describe('tool turns in what is sent', () => {
  it('go right before the answer they belong to', () => {
    const sent = toProviderMessages([message('user', 'איך מגיעים?'), message('assistant', 'בקו 161.', { toolTurns: [GEO] }), message('user', 'והבא?')]);
    expect(sent).toEqual([
      { role: 'user', content: 'איך מגיעים?' },
      { role: 'assistant', content: 'רגע. ', toolCalls: GEO.calls },
      { role: 'tool', toolCallId: 'c1', content: 'Haifa Center 32.82,34.99' },
      { role: 'assistant', content: 'בקו 161.' },
      { role: 'user', content: 'והבא?' },
    ]);
  });

  it('are left out, and the answer still goes, when they do not fit', () => {
    const big: ToolTurn = { ...GEO, results: ['x'.repeat(500)] };
    const sent = toProviderMessages([message('user', 'q'), message('assistant', 'answer', { toolTurns: [big] }), message('user', 'again')], 100);
    expect(sent).toEqual([
      { role: 'user', content: 'q' },
      { role: 'assistant', content: 'answer' },
      { role: 'user', content: 'again' },
    ]);
  });

  it('never open a conversation whose question was dropped', () => {
    const sent = toProviderMessages([message('user', 'x'.repeat(60)), message('assistant', 'answer', { toolTurns: [GEO] }), message('user', 'again')], 70);
    expect(sent[0].role).toBe('user');
    expect(sent.some((m) => m.role === 'tool')).toBe(false);
  });

  it('keep an answer with tool turns apart from the answer before it', () => {
    const sent = toProviderMessages([message('user', 'q'), message('assistant', 'first'), message('assistant', 'second', { toolTurns: [GEO] }), message('user', 'again')]);
    expect(sent.map((m) => m.role)).toEqual(['user', 'assistant', 'assistant', 'tool', 'assistant', 'user']);
  });
});

describe('stored tool turns', () => {
  const stored = (toolTurns: unknown, extra: Record<string, unknown> = {}) =>
    sanitizeChat({ id: 'c', createdAt: 1, messages: [{ id: 'm1', role: 'user', text: 'q', mode: 'tools' }, { id: 'm2', role: 'assistant', text: 'a', mode: 'tools', toolTurns, ...extra }] })?.messages[1];

  it('are kept on an answer in the tools mode, cut to size', () => {
    expect(stored([GEO, ROUTE])?.toolTurns).toEqual([GEO, ROUTE]);
    const long = stored([{ ...GEO, results: ['x'.repeat(MAX_TOOL_RESULT_CHARS + 10)] }])?.toolTurns;
    expect(long?.[0].results[0]).toHaveLength(MAX_TOOL_RESULT_CHARS);
  });

  it('are dropped on an answer in another mode, and on her messages', () => {
    expect(stored([GEO], { mode: 'chat' })).not.toHaveProperty('toolTurns');
    const hers = sanitizeChat({ id: 'c', createdAt: 1, messages: [{ id: 'm1', role: 'user', text: 'q', mode: 'tools', toolTurns: [GEO] }] });
    expect(hers?.messages[0]).not.toHaveProperty('toolTurns');
  });

  it('are dropped whole when any round is not right', () => {
    const call = GEO.calls[0];
    for (const bad of [
      'x',
      [],
      Array.from({ length: MAX_TOOL_TURNS + 1 }, () => GEO),
      [null],
      [{ ...GEO, text: 7 }],
      [{ ...GEO, calls: [], results: [] }],
      [{ ...GEO, results: [] }],
      [{ ...GEO, results: [7] }],
      [{ ...GEO, calls: [{ ...call, id: 'bad id' }] }],
      [{ ...GEO, calls: [{ ...call, name: 'bad name' }] }],
      [{ ...GEO, calls: [{ ...call, arguments: 'x'.repeat(MAX_TOOL_ARGUMENTS_CHARS + 1) }] }],
      [{ ...GEO, calls: [null] }],
      [{ ...GEO, calls: [call, call], results: ['a', 'b'] }],
      [{ ...GEO, calls: Array.from({ length: MAX_TOOL_CALLS_PER_REPLY + 1 }, (_, i) => ({ ...call, id: `c${i}` })), results: Array.from({ length: MAX_TOOL_CALLS_PER_REPLY + 1 }, () => 'r') }],
      [GEO, { text: '', calls: 'x', results: [] }],
    ]) {
      expect(stored(bad), JSON.stringify(bad).slice(0, 80)).not.toHaveProperty('toolTurns');
    }
  });
});
