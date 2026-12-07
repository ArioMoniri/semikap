/**
 * Theme management. The preference is persisted in localStorage and applied
 * as a class on <html>: `dark` or `light`, never both. Dark is the default,
 * because the shell frames the (dark) OHIF viewer; "system" follows the OS.
 */

export type Theme = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'tamias-theme';
export const DEFAULT_THEME: Theme = 'dark';

interface ThemeStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The part of <html> the theme touches. */
interface ThemeRoot {
  classList: { toggle(token: string, force?: boolean): boolean };
  style: { colorScheme: string };
}

function defaultStore(): ThemeStore | null {
  return typeof window === 'undefined' ? null : window.localStorage;
}

function systemPrefersDark(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return true;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function isTheme(v: unknown): v is Theme {
  return v === 'light' || v === 'dark' || v === 'system';
}

export function readStoredTheme(store: ThemeStore | null = defaultStore()): Theme {
  const v = store?.getItem(THEME_STORAGE_KEY);
  return isTheme(v) ? v : DEFAULT_THEME;
}

export function storeTheme(theme: Theme, store: ThemeStore | null = defaultStore()): void {
  store?.setItem(THEME_STORAGE_KEY, theme);
}

export function resolveTheme(theme: Theme, prefersDark: () => boolean = systemPrefersDark): ResolvedTheme {
  if (theme !== 'system') return theme;
  return prefersDark() ? 'dark' : 'light';
}

/** The theme a one-click toggle switches to: the opposite of what is shown. */
export function toggledTheme(theme: Theme, prefersDark: () => boolean = systemPrefersDark): ResolvedTheme {
  return resolveTheme(theme, prefersDark) === 'dark' ? 'light' : 'dark';
}

export function applyTheme(
  theme: Theme,
  root: ThemeRoot | null = typeof document === 'undefined' ? null : document.documentElement,
  prefersDark: () => boolean = systemPrefersDark
): ResolvedTheme {
  const resolved = resolveTheme(theme, prefersDark);
  if (root) {
    root.classList.toggle('dark', resolved === 'dark');
    root.classList.toggle('light', resolved === 'light');
    root.style.colorScheme = resolved;
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<ResolvedTheme>(THEME_EVENT, { detail: resolved }));
  }
  return resolved;
}

/** Fired on window whenever the applied theme changes. */
export const THEME_EVENT = 'tamias-theme-change';

/** Persist and apply in one step. */
export function setTheme(theme: Theme): ResolvedTheme {
  storeTheme(theme);
  return applyTheme(theme);
}

/**
 * Run once at app boot to apply the persisted theme and keep following the
 * OS preference while the choice is "system". Returns a teardown function.
 */
export function initTheme(): () => void {
  applyTheme(readStoredTheme());
  if (typeof window === 'undefined' || !window.matchMedia) return () => undefined;
  const mql = window.matchMedia('(prefers-color-scheme: dark)');
  const onChange = () => {
    if (readStoredTheme() === 'system') applyTheme('system');
  };
  mql.addEventListener('change', onChange);
  return () => mql.removeEventListener('change', onChange);
}
