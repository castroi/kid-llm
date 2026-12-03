import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyTheme, loadTheme, saveTheme, THEME_KEY } from './theme';

function memory(initial: Record<string, string> = {}) {
  const entries = new Map(Object.entries(initial));
  return {
    entries,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => void entries.set(key, value),
  };
}

const broken = {
  getItem: (): string | null => {
    throw new Error('refused');
  },
  setItem: () => {
    throw new Error('refused');
  },
};

describe('the theme', () => {
  afterEach(() => {
    delete document.documentElement.dataset.theme;
    document.head.innerHTML = '';
    vi.restoreAllMocks();
  });

  it("follows the phone's setting until she picks one", () => {
    expect(loadTheme(memory(), false)).toBe('light');
    expect(loadTheme(memory(), true)).toBe('dark');
  });

  it('keeps her choice over the phone setting', () => {
    expect(loadTheme(memory({ [THEME_KEY]: 'light' }), true)).toBe('light');
    expect(loadTheme(memory({ [THEME_KEY]: 'dark' }), false)).toBe('dark');
  });

  it("ignores anything saved that isn't a theme", () => {
    expect(loadTheme(memory({ [THEME_KEY]: 'purple' }), false)).toBe('light');
  });

  it('saves her choice', () => {
    const storage = memory();
    saveTheme('dark', storage);
    expect(storage.entries.get(THEME_KEY)).toBe('dark');
  });

  it('still works when the phone refuses storage', () => {
    expect(loadTheme(broken, true)).toBe('dark');
    expect(() => saveTheme('dark', broken)).not.toThrow();
  });

  it('marks the page and gives the bar colour the background token', () => {
    document.head.innerHTML = '<meta name="theme-color" content="#f7f8fc" />';
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ getPropertyValue: (name: string) => (name === '--bg' ? ' #14161f' : '') } as unknown as CSSStyleDeclaration);
    applyTheme('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.querySelector('meta[name="theme-color"]')!.getAttribute('content')).toBe('#14161f');
  });

  it('leaves the bar colour alone when the background is unknown', () => {
    document.head.innerHTML = '<meta name="theme-color" content="#f7f8fc" />';
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ getPropertyValue: () => '' } as unknown as CSSStyleDeclaration);
    applyTheme('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.querySelector('meta[name="theme-color"]')!.getAttribute('content')).toBe('#f7f8fc');
  });
});
