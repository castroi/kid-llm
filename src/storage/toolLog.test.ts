// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { forgetSetup } from './settings';
import { clearToolLog, loadToolLog, logToolCall, logToolCallEnd, MAX_LOGGED_CALLS, MAX_LOGGED_RESULT_CHARS, TOOL_LOG_KEY } from './toolLog';

function memory() {
  const entries = new Map<string, string>();
  return {
    entries,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => void entries.set(key, value),
    removeItem: (key: string) => void entries.delete(key),
  };
}

const refusing = {
  getItem: () => null,
  setItem: () => {
    throw new Error('full');
  },
  removeItem: () => {
    throw new Error('refused');
  },
};

const call = (id: string, at = 1) => ({ id, at, server: 'https://transit.foondy.uk/mcp', name: 'geocode', args: { query: 'חיפה' }, parentUse: false });
const logged = { id: 'a', at: 1, server: 'https://transit.foondy.uk/mcp', name: 'geocode', sent: '{"query":"חיפה"}', parentUse: false };

describe('the record of tool calls', () => {
  it('holds a call from the moment it goes out, and then how it ended', () => {
    const storage = memory();
    expect(logToolCall(call('a'), storage)).toBe(true);
    expect(loadToolLog(storage)).toEqual([{ ...logged, outcome: 'sent' }]);
    expect(logToolCallEnd('a', { outcome: 'answered', result: 'x'.repeat(MAX_LOGGED_RESULT_CHARS + 5) }, storage)).toBe(true);
    expect(loadToolLog(storage)).toEqual([{ ...logged, outcome: 'answered', result: 'x'.repeat(MAX_LOGGED_RESULT_CHARS), resultChars: MAX_LOGGED_RESULT_CHARS + 5 }]);
  });

  it('keeps the newest calls first, and no more than its limit', () => {
    const storage = memory();
    for (let i = 0; i <= MAX_LOGGED_CALLS; i++) logToolCall(call(`c${i}`, i), storage);
    const calls = loadToolLog(storage);
    expect(calls).toHaveLength(MAX_LOGGED_CALLS);
    expect(calls[0].id).toBe(`c${MAX_LOGGED_CALLS}`);
    expect(calls.at(-1)?.id).toBe('c1');
  });

  it('is removed by "delete all" and with the setup, and a call that ends later does not come back', () => {
    const storage = memory();
    logToolCall(call('a'), storage);
    expect(clearToolLog(storage)).toBe(true);
    expect(logToolCallEnd('a', { outcome: 'failed' }, storage)).toBe(true);
    expect(storage.entries.has(TOOL_LOG_KEY)).toBe(false);
    logToolCall(call('b'), storage);
    expect(forgetSetup(storage)).toBe(true);
    expect(storage.entries.has(TOOL_LOG_KEY)).toBe(false);
  });

  it('drops the older half when the phone is full, never the newest call', () => {
    const storage = memory();
    for (let i = 0; i < 9; i++) logToolCall(call(`c${i}`, i), storage);
    const limit = storage.entries.get(TOOL_LOG_KEY)!.length;
    const full = { ...storage, setItem: (key: string, value: string) => { if (value.length > limit) throw new Error('full'); storage.setItem(key, value); } };
    expect(logToolCall(call('new', 10), full)).toBe(true);
    expect(loadToolLog(storage).map((c) => c.id)).toEqual(['new', 'c8', 'c7', 'c6', 'c5']);
  });

  it('keeps how a call ended, and every other call, when only its result does not fit', () => {
    const storage = memory();
    logToolCall(call('a'), storage);
    logToolCall(call('b'), storage);
    const limit = storage.entries.get(TOOL_LOG_KEY)!.length + 50;
    const full = { ...storage, setItem: (key: string, value: string) => { if (value.length > limit) throw new Error('full'); storage.setItem(key, value); } };
    expect(logToolCallEnd('a', { outcome: 'answered', result: 'x'.repeat(500) }, full)).toBe(true);
    expect(loadToolLog(storage)).toEqual([{ ...logged, id: 'b', outcome: 'sent' }, { ...logged, outcome: 'answered' }]);
  });

  it('says so when the phone refuses, and leaves out what it cannot read', () => {
    expect(logToolCall(call('a'), refusing)).toBe(false);
    expect(clearToolLog(refusing)).toBe(false);
    const storage = memory();
    for (const bad of ['{bad', '{}', 'null']) {
      storage.setItem(TOOL_LOG_KEY, bad);
      expect(loadToolLog(storage)).toEqual([]);
    }
    storage.setItem(TOOL_LOG_KEY, JSON.stringify([null, { ...logged, outcome: 'other' }, { ...logged, at: 'x', outcome: 'sent' }, { ...logged, outcome: 'stopped' }]));
    expect(loadToolLog(storage)).toEqual([{ ...logged, outcome: 'stopped' }]);
  });
});
