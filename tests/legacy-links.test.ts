/**
 * Benchmark became Evaluate and Models became Library (UX spec §9.2, §13
 * PR 9). Every old link and every navigation state saved by an older version
 * must still open the right page: the §3.7 table, every current tab under
 * its old workspace id, and the stored state in localStorage.
 */
import { describe, expect, it } from 'vitest';
import {
  LEGACY_VIEWS,
  PANELS,
  WORKSPACES,
  defaultNav,
  historyUpdate,
  navFromHash,
  navToHash,
  panelAliases,
  readNav,
  sanitizeNav,
  storeNav,
  type PanelId,
  type WorkspaceId,
} from '../src/lib/ui/workspace';

function memStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

/** Where an old hash lands on a first run, as the address bar then shows it. */
const landsOn = (hash: string) => navToHash(navFromHash(defaultNav(), hash));

describe('old links (UX spec §3.7)', () => {
  // The Benchmark, Models and Foundation rows of the §3.7 table. Where the
  // table names a page a later PR adds (the comparisons list, New comparison,
  // a comparison's tabs, Library › Models), the link opens the current page
  // that holds the same tool.
  it.each([
    ['#/benchmark', '#/evaluate/score'],
    ['#/benchmark/score', '#/evaluate/score'],
    ['#/benchmark/import', '#/evaluate/import'],
    ['#/benchmark/leaderboard', '#/evaluate/leaderboard'],
    ['#/benchmark/compare', '#/evaluate/leaderboard'],
    ['#/benchmark/stats', '#/evaluate/leaderboard'],
    ['#/benchmark/tasks', '#/evaluate/tasks'],
    ['#/benchmark/roc', '#/evaluate/tasks'],
    ['#/benchmark/froc', '#/evaluate/tasks'],
    ['#/benchmark/classification', '#/evaluate/tasks'],
    ['#/benchmark/detection', '#/evaluate/tasks'],
    ['#/benchmark/analysis', '#/evaluate/analysis'],
    ['#/benchmark/monitoring', '#/monitor/agreement'],
    ['#/benchmark/drift', '#/monitor/inputs'],
    ['#/benchmark/stop-rules', '#/monitor/alerts'],
    ['#/benchmark/traces', '#/evaluate/traces'],
    ['#/models', '#/library/registry'],
    ['#/models/registry', '#/library/registry'],
    ['#/models/foundation', '#/library/foundation'],
    ['#/foundation', '#/library/foundation'],
    // Upper case and a trailing slash, as people type them.
    ['#/Benchmark/Leaderboard', '#/evaluate/leaderboard'],
    ['#/MODELS/', '#/library/registry'],
    // The new names.
    ['#/evaluate', '#/evaluate/score'],
    ['#/evaluate/statistics', '#/evaluate/leaderboard'],
    ['#/evaluate/report', '#/evaluate/analysis'],
    ['#/library', '#/library/registry'],
    ['#/library/models', '#/library/registry'],
  ])('%s opens %s', (hash, target) => {
    expect(landsOn(hash)).toBe(target);
    // The address is rewritten in place: Back does not return to the old link.
    const nav = navFromHash(defaultNav(), hash);
    expect(historyUpdate(hash, null, nav)).toEqual({ mode: 'replace', hash: target });
  });

  it('maps the two renamed workspaces and nothing else', () => {
    expect(LEGACY_VIEWS).toEqual({ benchmark: 'evaluate', models: 'library' });
    for (const ws of Object.values(LEGACY_VIEWS)) expect(WORKSPACES).toContain(ws);
    for (const old of Object.keys(LEGACY_VIEWS)) expect(WORKSPACES as readonly string[]).not.toContain(old);
  });

  // Every tab that exists today, and every other name it answers to, under the old workspace id.
  const oldTabs = Object.entries(LEGACY_VIEWS).flatMap(([old, ws]) =>
    (PANELS[ws] as readonly string[]).flatMap((tab) => [
      [old, ws, tab, tab],
      ...panelAliases(ws, tab as PanelId<typeof ws>).map((alias) => [old, ws, alias, tab]),
    ])
  ) as Array<[string, WorkspaceId, string, string]>;

  it.each(oldTabs)('#/%s/%s opens %s', (old, ws, slug, tab) => {
    const hash = `#/${old}/${slug}`;
    const target = `#/${ws}/${tab}`;
    // Old pages that moved to Monitor are covered above.
    if (navFromHash(defaultNav(), hash).view === 'monitor') return;
    expect(landsOn(hash)).toBe(target);
    expect(landsOn(`#/${ws}/${slug}`)).toBe(target);
  });

  it('covers every tab of Evaluate and Library', () => {
    expect(new Set(oldTabs.map(([, ws, , tab]) => `${ws}/${tab}`))).toEqual(
      new Set([...PANELS.evaluate.map((t) => `evaluate/${t}`), ...PANELS.library.map((t) => `library/${t}`)])
    );
  });

  it('an old link with no tab keeps the tab last used there', () => {
    const nav = navFromHash(navFromHash(defaultNav(), '#/evaluate/traces'), '#/benchmark');
    expect(navToHash(nav)).toBe('#/evaluate/traces');
  });

  it('still ignores links to nothing', () => {
    const nav = navFromHash(defaultNav(), '#/evaluate/traces');
    expect(navFromHash(nav, '#/benchmarks')).toBe(nav);
    expect(navFromHash(nav, '#/constructor')).toBe(nav);
    expect(navToHash(navFromHash(nav, '#/benchmark/nowhere'))).toBe('#/evaluate/traces');
    expect(navToHash(navFromHash(nav, '#/models/constructor'))).toBe('#/library/registry');
  });
});

describe('navigation saved by an older version', () => {
  it('reopens Benchmark as Evaluate and Models as Library, with their tabs and collapsed panels', () => {
    const s = memStore();
    s.setItem(
      'tamias.nav.v1',
      JSON.stringify({
        view: 'models',
        lastWorkspace: 'models',
        panel: { radiology: 'export', benchmark: 'traces', models: 'foundation', monitor: 'alerts' },
        collapsed: { radiology: false, benchmark: true, models: true, monitor: false },
      })
    );
    const nav = readNav(s);
    expect(nav.view).toBe('library');
    expect(nav.lastWorkspace).toBe('library');
    expect(nav.panel).toMatchObject({ radiology: 'export', evaluate: 'traces', library: 'foundation', monitor: 'alerts' });
    expect(nav.collapsed).toMatchObject({ evaluate: true, library: true, monitor: false });
    expect(navToHash(nav)).toBe('#/library/foundation');
    // Written back under the new ids, and read the same way again.
    storeNav(nav, s);
    const saved = JSON.parse(s.getItem('tamias.nav.v1')!) as { view: string; panel: object; collapsed: object };
    expect(saved.view).toBe('library');
    expect(Object.keys(saved.panel)).not.toContain('benchmark');
    expect(Object.keys(saved.collapsed)).not.toContain('models');
    expect(readNav(s)).toEqual(nav);
  });

  it('Settings opened from Benchmark returns to Evaluate', () => {
    const nav = sanitizeNav({ view: 'settings', lastWorkspace: 'benchmark', panel: { benchmark: 'import' } });
    expect(nav.view).toBe('settings');
    expect(nav.lastWorkspace).toBe('evaluate');
    expect(nav.panel.evaluate).toBe('import');
  });

  it('prefers what is saved under the new id when both are there', () => {
    const nav = sanitizeNav({
      view: 'evaluate',
      panel: { benchmark: 'traces', evaluate: 'tasks' },
      collapsed: { models: true, library: false },
    });
    expect(nav.panel.evaluate).toBe('tasks');
    expect(nav.collapsed.library).toBe(false);
  });

  it('drops an old tab that no longer exists, keeping the default', () => {
    const nav = sanitizeNav({ view: 'benchmark', panel: { benchmark: 'nope', models: 7 } });
    expect(nav.view).toBe('evaluate');
    expect(nav.panel.evaluate).toBe('score');
    expect(nav.panel.library).toBe('registry');
  });
});
