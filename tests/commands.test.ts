import { describe, expect, it } from 'vitest';
import {
  COMMAND_GROUPS,
  HOME_TASKS,
  PANEL_TITLES,
  SETTINGS,
  STATIC_COMMANDS,
  VIEW_TITLES,
  commandsWith,
  goTo,
  isPaletteShortcut,
  matchRange,
  nextFilter,
  paletteShortcutLabel,
  recentCommands,
  scoreCommand,
  searchCommands,
  settingAnchorId,
  type Command,
} from '../src/lib/ui/commands';
import { GLOSSARY } from '../src/lib/ui/glossary';
import {
  PANELS,
  WORKSPACES,
  defaultNav,
  selectPanel,
  type WorkspaceId,
} from '../src/lib/ui/workspace';
import type { RecentFile } from '../src/lib/state/recent-files';

const flat = (
  q: string,
  cmds: readonly Command[] = STATIC_COMMANDS,
  filter: Parameters<typeof searchCommands>[2] = 'all'
) => searchCommands(cmds, q, filter).flatMap((g) => g.items.map((i) => i.command));

const goesTo = (c: Command | undefined) => (c?.action.kind === 'go' ? c.action.to : null);

const file = (over: Partial<RecentFile> = {}): RecentFile => ({
  id: '1-liver.nii.gz',
  kind: 'image',
  name: 'liver.nii.gz',
  path: 'liver.nii.gz',
  bytes: 1024,
  loadedAt: '2026-12-01T10:00:00.000Z',
  ...over,
});

describe('command registry', () => {
  it('has unique ids and a known group for every command', () => {
    const ids = STATIC_COMMANDS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of STATIC_COMMANDS) {
      expect(COMMAND_GROUPS).toContain(c.group);
      expect(c.title.trim()).not.toBe('');
      // Helper text is one line (UX spec 9.1.7).
      if (c.description) expect(c.description.length, c.id).toBeLessThanOrEqual(120);
    }
  });

  it('offers every workspace and every panel under Go to, with a human title', () => {
    const goto = STATIC_COMMANDS.filter((c) => c.group === 'goto');
    for (const ws of WORKSPACES) {
      const c = goto.find((x) => {
        const to = goesTo(x);
        return to?.view === ws && !('panel' in to && to.panel);
      });
      expect(c?.title, ws).toBe(VIEW_TITLES[ws]);
      for (const p of PANELS[ws] as readonly string[]) {
        const pc = goto.find((x) => {
          const to = goesTo(x);
          return to?.view === ws && 'panel' in to && to.panel === p;
        });
        expect(pc?.title, `${ws}/${p}`).toBe((PANEL_TITLES[ws] as Record<string, string>)[p]);
        expect(pc?.where).toBe(VIEW_TITLES[ws]);
      }
    }
    expect(goto.some((c) => goesTo(c)?.view === 'settings')).toBe(true);
  });

  it('shows the Alt+Shift shortcut of each workspace', () => {
    const ws = (id: WorkspaceId) => STATIC_COMMANDS.find((c) => c.id === `goto:${id}`);
    expect(ws('radiology')?.shortcut).toBe('Alt+Shift+1');
    expect(ws('models')?.shortcut).toBe('Alt+Shift+4');
    expect(STATIC_COMMANDS.find((c) => c.id === 'goto:settings')?.shortcut).toBe('Alt+Shift+0');
  });

  it('has a Help entry for every glossary term, showing its definition', () => {
    for (const t of GLOSSARY) {
      const c = STATIC_COMMANDS.find((x) => x.action.kind === 'term' && x.action.term === t.id);
      expect(c?.group, t.id).toBe('help');
      expect(c?.description).toBe(t.definition);
      expect(c?.keywords).toContain(t.technical);
    }
  });

  it('has a Settings entry for every settings row, with a stable anchor id', () => {
    for (const s of SETTINGS) {
      const c = STATIC_COMMANDS.find(
        (x) => x.action.kind === 'setting' && x.action.setting === s.id
      );
      expect(c?.group, s.id).toBe('settings');
      expect(settingAnchorId(s.id)).toMatch(/^setting-[a-z0-9-]+$/);
    }
    expect(new Set(SETTINGS.map((s) => s.id)).size).toBe(SETTINGS.length);
    expect(SETTINGS.map((s) => s.label)).toEqual(
      expect.arrayContaining(['Theme', 'Hugging Face token', 'Model download folder'])
    );
  });

  it('marks four Home tasks', () => {
    expect(HOME_TASKS).toHaveLength(4);
    for (const c of HOME_TASKS) expect(c.group).toBe('tasks');
  });

  it('every navigation target names a real panel', () => {
    for (const c of STATIC_COMMANDS) {
      const to = goesTo(c);
      if (!to || to.view === 'settings' || !('panel' in to) || !to.panel) continue;
      expect(PANELS[to.view] as readonly string[], c.id).toContain(to.panel);
    }
  });
});

describe('recent files', () => {
  it('lists the names Settings › Files already shows, newest first, and leads to that row', () => {
    const cmds = recentCommands([file(), file({ id: '2', name: 'unet.onnx', kind: 'model' })]);
    expect(cmds.map((c) => c.title)).toEqual(['liver.nii.gz', 'unet.onnx']);
    expect(cmds[0]?.group).toBe('recent');
    expect(cmds[0]?.action).toEqual({ kind: 'setting', setting: 'files' });
    expect(cmds[1]?.description).toMatch(/^Model/);
  });

  it('caps the list', () => {
    const many = Array.from({ length: 30 }, (_, i) => file({ id: String(i), name: `f${i}.nii` }));
    expect(recentCommands(many).length).toBeLessThanOrEqual(8);
  });
});

describe('search ranking', () => {
  it('"drift" lands on Monitoring first (the 9.2 rename to Input change)', () => {
    const first = flat('drift')[0];
    expect(goesTo(first)).toEqual({ view: 'benchmark', panel: 'monitoring' });
    // The glossary entry is found too.
    expect(flat('drift').some((c) => c.id === 'help:input-change')).toBe(true);
  });

  it('"lock" finds Freeze comparison', () => {
    const titles = flat('lock').map((c) => c.title);
    expect(titles.some((t) => /Freeze/.test(t))).toBe(true);
  });

  it('"roc" finds Classification and detection through the alias table', () => {
    const hits = flat('roc');
    expect(hits.some((c) => c.title === 'Classification and detection')).toBe(true);
  });

  it('finds the Labels settings row and the Readers section', () => {
    expect(flat('label schema')[0]?.id).toBe('setting:label-schema');
    const readers = flat('consensus').find((c) => c.id === 'task:readers');
    expect(goesTo(readers)).toEqual({ view: 'benchmark', panel: 'score' });
  });

  it('"theme" puts the Theme setting first', () => {
    expect(flat('theme')[0]?.id).toBe('setting:theme');
  });

  it('"hd95" and "what is hd95" find the boundary error term', () => {
    expect(flat('hd95')[0]?.id).toBe('help:hd95');
    expect(flat('what is HD95?')[0]?.id).toBe('help:hd95');
  });

  it('matches typos as a subsequence, but ranks contiguous matches higher', () => {
    expect(flat('hgface')[0]?.id).toBe('setting:huggingface-token');
    const exact = scoreCommand(STATIC_COMMANDS.find((c) => c.id === 'setting:theme')!, 'theme');
    const fuzzy = scoreCommand(STATIC_COMMANDS.find((c) => c.id === 'setting:theme')!, 'thme');
    expect(exact).toBeGreaterThan(fuzzy);
    expect(fuzzy).toBeGreaterThan(0);
  });

  it('matches several words in any order', () => {
    expect(flat('models compare').some((c) => c.id === 'task:compare-models')).toBe(true);
  });

  it('returns nothing for nonsense', () => {
    expect(flat('zzzqqq')).toEqual([]);
  });

  it('keeps the group order of spec 6 and puts the best match first in each group', () => {
    const groups = searchCommands(STATIC_COMMANDS, 'compa', 'all').map((g) => g.group);
    const order = groups.map((g) => COMMAND_GROUPS.indexOf(g));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(groups[0]).toBe('tasks');
  });

  it('drops weak matches when strong ones exist', () => {
    const hits = searchCommands(STATIC_COMMANDS, 'theme', 'all').flatMap((g) => g.items);
    const top = hits[0]!.score;
    for (const h of hits) expect(h.score).toBeGreaterThanOrEqual(top * 0.5);
  });

  it('an empty query shows Recent and then the four Home tasks', () => {
    const cmds = commandsWith([file()]);
    const groups = searchCommands(cmds, '  ', 'all');
    expect(groups.map((g) => g.group)).toEqual(['tasks', 'recent']);
    expect(groups[0]?.items.map((i) => i.command)).toEqual(HOME_TASKS);
    expect(groups[1]?.items[0]?.command.title).toBe('liver.nii.gz');
  });

  it('a filter keeps one group, without the per-group cap', () => {
    const groups = searchCommands(STATIC_COMMANDS, '', 'help');
    expect(groups.map((g) => g.group)).toEqual(['help']);
    expect(groups[0]?.items.length).toBe(GLOSSARY.length);
    expect(flat('e', STATIC_COMMANDS, 'settings').every((c) => c.group === 'settings')).toBe(true);
  });

  it('Tab cycles the filter through every group and back to all', () => {
    let f: ReturnType<typeof nextFilter> = 'all';
    const seen: string[] = [];
    for (let i = 0; i <= COMMAND_GROUPS.length; i++) {
      seen.push(f);
      f = nextFilter(f, 1);
    }
    expect(seen).toEqual(['all', ...COMMAND_GROUPS]);
    expect(f).toBe('all');
    expect(nextFilter('all', -1)).toBe(COMMAND_GROUPS[COMMAND_GROUPS.length - 1]);
  });

  it('finds the range to highlight in a title', () => {
    expect(matchRange('Compare two models', 'compa')).toEqual([0, 5]);
    expect(matchRange('Compare two models', 'TWO')).toEqual([8, 11]);
    expect(matchRange('Compare two models', 'xyz')).toBeNull();
    expect(matchRange('Compare two models', '')).toBeNull();
  });
});

describe('navigation', () => {
  it('goes to a panel, showing and expanding its workspace', () => {
    const start = { ...defaultNav(), collapsed: { ...defaultNav().collapsed, benchmark: true } };
    const nav = goTo(start, { view: 'benchmark', panel: 'monitoring' });
    expect(nav.view).toBe('benchmark');
    expect(nav.panel.benchmark).toBe('monitoring');
    expect(nav.collapsed.benchmark).toBe(false);
  });

  it('never toggles: going to the view already shown keeps it open', () => {
    const inSettings = goTo(defaultNav(), { view: 'settings' });
    expect(inSettings.view).toBe('settings');
    expect(goTo(inSettings, { view: 'settings' }).view).toBe('settings');
    const rad = goTo(defaultNav(), { view: 'radiology' });
    expect(rad.view).toBe('radiology');
    expect(rad.collapsed.radiology).toBe(false);
  });

  it('a workspace without a panel keeps the panel it had', () => {
    const nav = goTo(selectPanel(defaultNav(), 'benchmark', 'traces'), { view: 'radiology' });
    expect(goTo(nav, { view: 'benchmark' }).panel.benchmark).toBe('traces');
  });
});

describe('palette shortcut', () => {
  const key = (over: Partial<Parameters<typeof isPaletteShortcut>[0]>) => ({
    key: 'k',
    code: 'KeyK',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...over,
  });

  it('is Ctrl+K or Cmd+K, on any layout', () => {
    expect(isPaletteShortcut(key({ ctrlKey: true }))).toBe(true);
    expect(isPaletteShortcut(key({ metaKey: true }))).toBe(true);
    expect(isPaletteShortcut(key({ ctrlKey: true, key: 'л' }))).toBe(true);
    expect(isPaletteShortcut(key({ ctrlKey: true, code: '', key: 'K' }))).toBe(true);
  });

  it('ignores plain K and other modifier combinations', () => {
    expect(isPaletteShortcut(key({}))).toBe(false);
    expect(isPaletteShortcut(key({ ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isPaletteShortcut(key({ ctrlKey: true, altKey: true }))).toBe(false);
    expect(isPaletteShortcut(key({ ctrlKey: true, key: 'j', code: 'KeyJ' }))).toBe(false);
  });

  it('is labelled for the platform', () => {
    expect(paletteShortcutLabel(true)).toBe('⌘K');
    expect(paletteShortcutLabel(false)).toBe('Ctrl K');
  });
});
