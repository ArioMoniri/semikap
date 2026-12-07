import { useEffect, useState } from 'react';
import { THEME_EVENT, readStoredTheme, resolveTheme, type ResolvedTheme } from './theme';

/** Tracks the theme applied to <html>, whoever changed it. */
export function useResolvedTheme(): ResolvedTheme {
  const [theme, set] = useState<ResolvedTheme>(() => resolveTheme(readStoredTheme()));
  useEffect(() => {
    const on = (e: Event) => set((e as CustomEvent<ResolvedTheme>).detail);
    window.addEventListener(THEME_EVENT, on);
    return () => window.removeEventListener(THEME_EVENT, on);
  }, []);
  return theme;
}
