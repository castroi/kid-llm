import { useCallback, useEffect, useState } from 'react';
import { applyTheme, loadTheme, phoneSetting, saveTheme, type Theme } from '../storage/theme';

/**
 * The theme on the screen, and a way to switch it that is remembered on the phone. Until she
 * picks one, an app left open follows the iPhone when its setting changes (Automatic at sunset).
 */
export function useTheme(): { theme: Theme; toggle: () => void } {
  const [theme, setTheme] = useState<Theme>(() => loadTheme());
  useEffect(() => {
    applyTheme(theme);
  }, [theme]);
  useEffect(() => {
    const phone = phoneSetting();
    if (!phone) return;
    // loadTheme keeps her saved choice; only with none does the phone's new setting count.
    const follow = () => setTheme(loadTheme());
    phone.addEventListener('change', follow);
    return () => phone.removeEventListener('change', follow);
  }, []);
  const toggle = useCallback(() => {
    const next = theme === 'dark' ? 'light' : 'dark';
    saveTheme(next);
    setTheme(next);
  }, [theme]);
  return { theme, toggle };
}
