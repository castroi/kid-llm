// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { clearLastPicks, LAST_PICKS_KEY, loadLastPicks, saveLastPicks } from './lastPicks';

function memory(initial: Record<string, string> = {}) {
  const entries = new Map(Object.entries(initial));
  return {
    entries,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => void entries.set(key, value),
    removeItem: (key: string) => void entries.delete(key),
  };
}

const refusing = {
  getItem: () => {
    throw new Error('denied');
  },
  setItem: () => {
    throw new Error('denied');
  },
  removeItem: () => {
    throw new Error('denied');
  },
};

describe("a parent's last picks of model", () => {
  it('are none on a new phone', () => {
    expect(loadLastPicks(memory())).toEqual({});
  });

  it('keep the text, drawing and tools picks apart, as they were picked', () => {
    const storage = memory();
    const picks = {
      pick: { provider: 'payperq', model: 'glm', search: 'on', zdr: true, functionCalling: true },
      drawPick: { provider: 'venice', model: 'flux-dev' },
      toolsPick: { provider: 'venice', model: 'qwen', functionCalling: true },
    } as const;
    saveLastPicks(picks, storage);
    expect(loadLastPicks(storage)).toEqual(picks);
  });

  it('are checked like a chat\'s own picks, on the way in and out', () => {
    // A router, a provider that can't draw, unknown fields: dropped.
    const storage = memory({
      [LAST_PICKS_KEY]: JSON.stringify({ pick: { provider: 'payperq', model: 'openrouter/auto', search: 'on' }, drawPick: { provider: 'payperq', model: 'flux-dev' }, toolsPick: { provider: 'venice', model: 'glm', functionCalling: true, e2ee: true }, apiKey: 'sk-x' }),
    });
    expect(loadLastPicks(storage)).toEqual({});
    saveLastPicks({ drawPick: { provider: 'payperq', model: 'flux-dev' } }, storage);
    expect(storage.entries.has(LAST_PICKS_KEY)).toBe(false);
    expect(loadLastPicks(memory({ [LAST_PICKS_KEY]: 'not json' }))).toEqual({});
    expect(loadLastPicks(memory({ [LAST_PICKS_KEY]: '[1]' }))).toEqual({});
  });

  it('are removed once there are none left, and by clearing', () => {
    const storage = memory();
    saveLastPicks({ drawPick: { provider: 'venice', model: 'flux-dev' } }, storage);
    saveLastPicks({}, storage);
    expect(storage.entries.has(LAST_PICKS_KEY)).toBe(false);
    saveLastPicks({ drawPick: { provider: 'venice', model: 'flux-dev' } }, storage);
    expect(clearLastPicks(storage)).toBe(true);
    expect(loadLastPicks(storage)).toEqual({});
  });

  it('cost nothing when the phone refuses', () => {
    expect(loadLastPicks(refusing)).toEqual({});
    expect(() => saveLastPicks({ drawPick: { provider: 'venice', model: 'flux-dev' } }, refusing)).not.toThrow();
    expect(clearLastPicks(refusing)).toBe(false);
  });
});
