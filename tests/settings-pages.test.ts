import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SETTINGS, STATIC_COMMANDS, goTo, settingAnchorId } from '../src/lib/ui/commands';
import {
  SETTINGS_GROUPS,
  resolveSettingsPlace,
  settingsGroupOf,
  settingsPlaceLabel,
  type SettingsPlace,
} from '../src/lib/ui/settings-pages';
import {
  closeSettings,
  defaultNav,
  historyUpdate,
  navFromHash,
  navToHash,
  openSettings,
  sanitizeNav,
  selectView,
  showWorkspace,
} from '../src/lib/ui/workspace';

/** Settings' groups, pages and addresses (UX spec §3.6, §3.7). */

const PAGES = SETTINGS_GROUPS.flatMap((g) => g.pages.map((p) => p.id));

describe('settings groups', () => {
  it('follow the spec: General, This computer, Privacy, About', () => {
    expect(SETTINGS_GROUPS.map((g) => [g.label, g.pages.map((p) => p.label)])).toEqual([
      ['General', ['Appearance', 'Keyboard', 'Labels']],
      ['This computer', ['Compute', 'Storage', 'Viewer tools']],
      ['Privacy', ['Network', 'Activity log', 'Crash reports']],
      ['About', []],
    ]);
  });

  it('have ids no page shares, so every address names one place', () => {
    const ids = [...SETTINGS_GROUPS.map((g) => g.id), ...PAGES];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('name each page with its group', () => {
    expect(settingsPlaceLabel('storage')).toBe('This computer › Storage');
    expect(settingsPlaceLabel('privacy')).toBe('Privacy');
    expect(settingsGroupOf('activity').id).toBe('privacy');
    expect(settingsGroupOf('about').id).toBe('about');
  });
});

describe('settings addresses', () => {
  const at = (hash: string) => navFromHash(defaultNav(), hash);

  it('#/settings lands on General (§3.7), even when another page was open last', () => {
    expect(navToHash(at('#/settings'))).toBe('#/settings/general');
    expect(navToHash(at('#/settings/'))).toBe('#/settings/general');
    const lastOnStorage = openSettings(defaultNav(), 'storage');
    expect(navToHash(navFromHash(lastOnStorage, '#/settings'))).toBe('#/settings/general');
  });

  it('names a group or a page, in any case', () => {
    for (const g of SETTINGS_GROUPS) expect(navToHash(at(`#/settings/${g.id}`))).toBe(`#/settings/${g.id}`);
    // Labels moved to Library › Label lists (#94); its old address opens them there.
    for (const p of PAGES.filter((x) => x !== 'labels')) expect(navToHash(at(`#/settings/${p}`))).toBe(`#/settings/${p}`);
    expect(navToHash(at('#/settings/labels'))).toBe('#/library/labels');
    expect(at('#/settings/Storage').settings).toBe('storage');
  });

  it('keeps old section names and row ids working', () => {
    const cases: Array<[string, SettingsPlace]> = [
      ['privacy-and-audit', 'privacy'],
      ['about-and-updates', 'about'],
      ['audit-log', 'activity'],
      ['huggingface-token', 'storage'],
      ['offline', 'storage'],
      ['label-schema', 'labels'],
      ['shortcuts', 'keyboard'],
      ['this-computer', 'computer'],
      ['ohif-ai-tools', 'viewer'],
    ];
    for (const [slug, place] of cases) expect(resolveSettingsPlace(slug), slug).toBe(place);
    // Every row id opens the page the row is on.
    for (const s of SETTINGS) {
      expect(resolveSettingsPlace(s.id), s.id).toBe(s.page);
    }
  });

  it('sends an unknown place to General', () => {
    expect(navToHash(at('#/settings/nowhere'))).toBe('#/settings/general');
    expect(resolveSettingsPlace('constructor')).toBeNull();
  });

  it('rewrites #/settings in place (no extra history entry)', () => {
    const next = at('#/settings');
    expect(historyUpdate('#/settings', next, next)).toEqual({ mode: 'replace', hash: '#/settings/general' });
  });

  it('remembers the last place across reloads, and drops a bad one', () => {
    const nav = openSettings(defaultNav(), 'activity');
    expect(sanitizeNav(JSON.parse(JSON.stringify(nav))).settings).toBe('activity');
    expect(sanitizeNav({ ...nav, settings: 'bogus' }).settings).toBe('general');
    expect(sanitizeNav({ view: 'settings' }).settings).toBe('general');
  });

  it('the rail reopens the last place; Exit returns to the last workspace', () => {
    let nav = showWorkspace(defaultNav(), 'monitor');
    nav = openSettings(nav, 'crash-reports');
    expect(nav.view).toBe('settings');
    nav = closeSettings(nav);
    expect(nav.view).toBe('monitor');
    nav = selectView(nav, 'settings');
    expect(navToHash(nav)).toBe('#/settings/crash-reports');
    expect(selectView(nav, 'settings').view).toBe('monitor');
  });

  it('a command opens the page its setting is on, and "Settings" keeps the last place', () => {
    const onStorage = goTo(defaultNav(), { view: 'settings', place: 'storage' });
    expect(navToHash(onStorage)).toBe('#/settings/storage');
    expect(navToHash(goTo(onStorage, { view: 'settings' }))).toBe('#/settings/storage');
  });
});

describe('every setting is findable (UX spec §6)', () => {
  const page = readFileSync('src/components/SettingsPage.tsx', 'utf8');
  const rendered = [...page.matchAll(/<Row id="([a-z0-9-]+)"/g)].map((m) => m[1]!);
  // About is one block, not a Row.
  if (page.includes("settingAnchorId('about')")) rendered.push('about');

  it('every row on a settings screen is a registry row', () => {
    expect(rendered.length).toBeGreaterThan(10);
    expect(new Set(rendered).size).toBe(rendered.length);
    expect([...rendered].sort()).toEqual(SETTINGS.map((s) => s.id).sort());
  });

  it('every settings row id has a palette command that opens it', () => {
    // Label lists moved to Library (#94): the palette opens them there.
    for (const id of rendered.filter((x) => x !== 'label-schema')) {
      const c = STATIC_COMMANDS.find((x) => x.action.kind === 'setting' && x.action.setting === id);
      expect(c, id).toBeDefined();
      expect(c!.group).toBe('settings');
      expect(settingAnchorId(c!.action.kind === 'setting' ? c!.action.setting : 'theme')).toBe(`setting-${id}`);
    }
  });

  it('every row names the page it is on, as the nav names it', () => {
    for (const s of SETTINGS) {
      const g = settingsGroupOf(s.page);
      const label = g.id === s.page ? g.label : g.pages.find((p) => p.id === s.page)!.label;
      expect(s.section, s.id).toBe(label);
    }
    // Every page has at least one row.
    for (const p of PAGES) expect(SETTINGS.some((s) => s.page === p), p).toBe(true);
  });
});
