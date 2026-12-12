// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { forgetSetup } from './settings';
import { loadStarredModels, MAX_STARRED_PER_PROVIDER, saveStarredModels, STARRED_MODELS_KEY, starredFirst, withStar } from './starredModels';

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

const NONE = { venice: [], payperq: [] };

describe('starred models', () => {
  it('are none on a new phone, and when they can not be read', () => {
    expect(loadStarredModels(memory())).toEqual(NONE);
    expect(loadStarredModels(refusing)).toEqual(NONE);
    expect(loadStarredModels(memory({ [STARRED_MODELS_KEY]: '{not json' }))).toEqual(NONE);
    expect(loadStarredModels(memory({ [STARRED_MODELS_KEY]: '"text"' }))).toEqual(NONE);
  });

  it('are kept for each provider apart, in the order they were starred', () => {
    const storage = memory();
    saveStarredModels({ venice: ['glm', 'qwen'], payperq: ['private/deepseek'] }, storage);
    expect(loadStarredModels(storage)).toEqual({ venice: ['glm', 'qwen'], payperq: ['private/deepseek'] });
  });

  it('keep only model names, each once, and no more than the limit', () => {
    const many = Array.from({ length: MAX_STARRED_PER_PROVIDER + 5 }, (_, i) => `m-${i}`);
    const storage = memory({
      [STARRED_MODELS_KEY]: JSON.stringify({ venice: ['glm', 'glm', 'has space', 7, null, 'a‮b', 'x'.repeat(500)], payperq: many, other: ['glm'] }),
    });
    const loaded = loadStarredModels(storage);
    expect(loaded.venice).toEqual(['glm']);
    expect(loaded.payperq).toEqual(many.slice(0, MAX_STARRED_PER_PROVIDER));
    expect(Object.keys(loaded).sort()).toEqual(['payperq', 'venice']);
  });

  it('remove the entry when none are left, and survive a phone that refuses', () => {
    const storage = memory({ [STARRED_MODELS_KEY]: JSON.stringify({ venice: ['glm'] }) });
    saveStarredModels(NONE, storage);
    expect(storage.entries.has(STARRED_MODELS_KEY)).toBe(false);
    expect(() => saveStarredModels({ venice: ['glm'], payperq: [] }, refusing)).not.toThrow();
  });

  it('add a star last and take one away, never past the limit', () => {
    const one = withStar(NONE, 'venice', 'glm', true);
    expect(one).toEqual({ venice: ['glm'], payperq: [] });
    expect(withStar(one, 'venice', 'qwen', true).venice).toEqual(['glm', 'qwen']);
    expect(withStar(one, 'venice', 'glm', true).venice).toEqual(['glm']);
    expect(withStar(one, 'venice', 'glm', false)).toEqual(NONE);
    expect(withStar(one, 'venice', 'has space', true).venice).toEqual(['glm']);
    const full = { venice: Array.from({ length: MAX_STARRED_PER_PROVIDER }, (_, i) => `m-${i}`), payperq: [] };
    expect(withStar(full, 'venice', 'one-more', true).venice).toHaveLength(MAX_STARRED_PER_PROVIDER);
  });

  it("show the starred models first, each part in the list's own order", () => {
    const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
    expect(starredFirst(list, ['d', 'b', 'gone']).map((m) => m.id)).toEqual(['b', 'd', 'a', 'c']);
    expect(starredFirst(list, []).map((m) => m.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('go when the setup is forgotten', () => {
    const storage = memory({ [STARRED_MODELS_KEY]: JSON.stringify({ venice: ['glm'] }) });
    expect(forgetSetup(storage)).toBe(true);
    expect(storage.entries.has(STARRED_MODELS_KEY)).toBe(false);
  });
});
