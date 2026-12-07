import { describe, expect, it } from 'vitest';
import {
  PANELS,
  WORKSPACES,
  closeSettings,
  defaultNav,
  navFromHash,
  navToHash,
  parseHash,
  readNav,
  sanitizeNav,
  selectPanel,
  selectView,
  storeNav,
  viewForShortcut,
} from '../src/lib/ui/workspace';

function memStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

describe('workspace navigation', () => {
  it('has four workspaces, each with a valid default panel', () => {
    expect(WORKSPACES).toEqual(['radiology', 'pathology', 'benchmark', 'models']);
    const nav = defaultNav();
    expect(nav.view).toBe('radiology');
    for (const ws of WORKSPACES) {
      const p = nav.panel[ws];
      if (PANELS[ws].length) expect(PANELS[ws]).toContain(p);
      else expect(p).toBeNull();
    }
  });

  it('switches workspace, keeping each workspace panel state', () => {
    let nav = selectPanel(defaultNav(), 'radiology', 'export');
    nav = selectView(nav, 'benchmark');
    expect(nav.view).toBe('benchmark');
    nav = selectPanel(nav, 'benchmark', 'monitoring');
    nav = selectView(nav, 'radiology');
    expect(nav.panel.radiology).toBe('export');
    expect(nav.panel.benchmark).toBe('monitoring');
  });

  it('clicking the active workspace toggles its left panel only', () => {
    let nav = selectView(defaultNav(), 'radiology');
    expect(nav.collapsed.radiology).toBe(true);
    expect(nav.view).toBe('radiology');
    nav = selectView(nav, 'benchmark');
    expect(nav.collapsed.benchmark).toBe(false);
    nav = selectView(nav, 'radiology');
    expect(nav.collapsed.radiology).toBe(true);
    nav = selectView(nav, 'radiology');
    expect(nav.collapsed.radiology).toBe(false);
  });

  it('opening a panel expands a collapsed workspace', () => {
    let nav = selectView(defaultNav(), 'radiology');
    nav = selectPanel(nav, 'radiology', 'model');
    expect(nav.collapsed.radiology).toBe(false);
    expect(nav.panel.radiology).toBe('model');
  });

  it('Settings remembers where it was opened from', () => {
    let nav = selectView(defaultNav(), 'benchmark');
    nav = selectView(nav, 'settings');
    expect(nav.view).toBe('settings');
    expect(closeSettings(nav).view).toBe('benchmark');
    expect(selectView(nav, 'settings').view).toBe('benchmark');
  });

  it('persists and restores, ignoring unknown or corrupt values', () => {
    const s = memStore();
    const nav = selectPanel(selectView(defaultNav(), 'models'), 'benchmark', 'traces');
    storeNav(nav, s);
    expect(readNav(s)).toEqual(nav);
    s.setItem('tamias.nav.v1', '{not json');
    expect(readNav(s)).toEqual(defaultNav());
    const odd = sanitizeNav({ view: 'billing', panel: { benchmark: 'nope', radiology: 'segment' }, collapsed: { models: 'yes' } });
    expect(odd.view).toBe('radiology');
    expect(odd.panel.benchmark).toBe('score');
    expect(odd.panel.radiology).toBe('segment');
    expect(odd.collapsed.models).toBe(false);
  });

  it('maps the URL hash both ways', () => {
    expect(parseHash('#/benchmark/monitoring')).toEqual({ view: 'benchmark', panel: 'monitoring' });
    expect(parseHash('#/nowhere')).toBeNull();
    expect(parseHash('#/foundation')).toEqual({ view: 'models', panel: 'foundation' });
    expect(parseHash('')).toBeNull();
    const nav = navFromHash(defaultNav(), '#/benchmark/monitoring');
    expect(nav.view).toBe('benchmark');
    expect(nav.panel.benchmark).toBe('monitoring');
    expect(navToHash(nav)).toBe('#/benchmark/monitoring');
    expect(navFromHash(defaultNav(), '#/benchmark/bogus').panel.benchmark).toBe('score');
    expect(navToHash(navFromHash(defaultNav(), '#/pathology'))).toBe('#/pathology');
    expect(navToHash(navFromHash(defaultNav(), '#/settings'))).toBe('#/settings');
  });

  it('maps Alt+digit to a view, but never while typing', () => {
    const base = { altKey: true, ctrlKey: false, metaKey: false, targetIsEditable: false };
    expect(viewForShortcut({ ...base, code: 'Digit1' })).toBe('radiology');
    expect(viewForShortcut({ ...base, code: 'Digit4' })).toBe('models');
    expect(viewForShortcut({ ...base, code: 'Digit0' })).toBe('settings');
    expect(viewForShortcut({ ...base, code: 'Digit5' })).toBeNull();
    expect(viewForShortcut({ ...base, code: 'Digit2', targetIsEditable: true })).toBeNull();
    expect(viewForShortcut({ ...base, altKey: false, code: 'Digit2' })).toBeNull();
  });
});
