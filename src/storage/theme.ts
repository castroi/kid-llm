/**
 * Light or dark, picked with the button in the top bar. Kept on the phone apart from the
 * settings: it is hers to change, keeps her safe from nothing, and is never in a backup.
 * Until she picks one, the app follows the iPhone's own setting.
 */
export const THEME_KEY = 'kid-llm.theme.v1';

export type Theme = 'light' | 'dark';

type KeyValue = Pick<Storage, 'getItem' | 'setItem'>;

/** The saved choice, or the phone's own setting when there is none (or it can't be read). */
export function loadTheme(storage: KeyValue = localStorage, phonePrefersDark = prefersDark()): Theme {
  let saved: string | null = null;
  try {
    saved = storage.getItem(THEME_KEY);
  } catch {
    // Storage refused (private mode): fall back to the phone's setting.
  }
  if (saved === 'light' || saved === 'dark') return saved;
  return phonePrefersDark ? 'dark' : 'light';
}

/** Saves her choice; if the phone refuses, the theme still changes until the app closes. */
export function saveTheme(theme: Theme, storage: KeyValue = localStorage): void {
  try {
    storage.setItem(THEME_KEY, theme);
  } catch {
    // Not saved; nothing else depends on it.
  }
}

/**
 * Puts the theme on the page: the colour tokens in src/styles.css follow `data-theme`, and the
 * theme-color tag is given the page's own background token (Safari's bars in a browser tab).
 * On the home screen iOS colours the status bar by the phone's own setting, not by this tag.
 */
export function applyTheme(theme: Theme, root: HTMLElement = document.documentElement): void {
  root.dataset.theme = theme;
  const bar = root.ownerDocument.querySelector('meta[name="theme-color"]');
  const background = getComputedStyle(root).getPropertyValue('--bg').trim();
  if (bar && background) bar.setAttribute('content', background);
}

/** The phone's own setting, or null where the browser can't tell (tests, old browsers). */
export function phoneSetting(): MediaQueryList | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
}

function prefersDark(): boolean {
  return phoneSetting()?.matches === true;
}
