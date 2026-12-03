import { useCallback, useEffect, useState } from 'react';
import { applyTheme, loadTheme, saveTheme, type Theme } from '../storage/theme';

/** The theme on the screen, and a way to switch it that is remembered on the phone. */
export function useTheme(): { theme: Theme; toggle: () => void } {
  const [theme, setTheme] = useState<Theme>(() => loadTheme());
  useEffect(() => {
    applyTheme(theme);
  }, [theme]);
  const toggle = useCallback(() => {
    const next = theme === 'dark' ? 'light' : 'dark';
    saveTheme(next);
    setTheme(next);
  }, [theme]);
  return { theme, toggle };
}
