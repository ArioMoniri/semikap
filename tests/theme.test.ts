import { describe, expect, it } from 'vitest';
import {
  DEFAULT_THEME,
  THEME_STORAGE_KEY,
  applyTheme,
  readStoredTheme,
  resolveTheme,
  storeTheme,
  toggledTheme,
} from '../src/lib/ui/theme';

function memStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

function fakeRoot() {
  const classes = new Set<string>();
  return {
    classes,
    classList: {
      toggle(token: string, force?: boolean) {
        const on = force ?? !classes.has(token);
        if (on) classes.add(token);
        else classes.delete(token);
        return on;
      },
    },
    style: { colorScheme: '' },
  };
}

describe('theme', () => {
  it('defaults to dark when nothing (or garbage) is stored', () => {
    expect(DEFAULT_THEME).toBe('dark');
    const s = memStore();
    expect(readStoredTheme(s)).toBe('dark');
    s.setItem(THEME_STORAGE_KEY, 'sepia');
    expect(readStoredTheme(s)).toBe('dark');
    expect(readStoredTheme(null)).toBe('dark');
  });

  it('round-trips a stored choice', () => {
    const s = memStore();
    storeTheme('light', s);
    expect(readStoredTheme(s)).toBe('light');
    storeTheme('system', s);
    expect(readStoredTheme(s)).toBe('system');
  });

  it('resolves system from the OS preference', () => {
    expect(resolveTheme('system', () => true)).toBe('dark');
    expect(resolveTheme('system', () => false)).toBe('light');
    expect(resolveTheme('light', () => true)).toBe('light');
  });

  it('toggles to the opposite of what is shown', () => {
    expect(toggledTheme('dark')).toBe('light');
    expect(toggledTheme('light')).toBe('dark');
    expect(toggledTheme('system', () => false)).toBe('dark');
  });

  it('applies exactly one of the dark / light classes and the colour scheme', () => {
    const root = fakeRoot();
    expect(applyTheme('light', root)).toBe('light');
    expect([...root.classes]).toEqual(['light']);
    expect(root.style.colorScheme).toBe('light');
    applyTheme('dark', root);
    expect([...root.classes]).toEqual(['dark']);
    expect(root.style.colorScheme).toBe('dark');
    applyTheme('system', root, () => false);
    expect([...root.classes]).toEqual(['light']);
  });
});
