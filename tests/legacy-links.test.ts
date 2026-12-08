/**
 * Benchmark became Evaluate and Models became Library (UX spec §9.2, §13
 * PR 9); Radiology and Pathology became the two viewers of Review, with the
 * steps Open, Run, Segment and Export (§3.2, PR 12). Every old link and every
 * navigation state saved by an older version must still open the right page:
 * the §3.7 table, every current tab under its old workspace id, and the
 * stored state in localStorage.
 */
import { describe, expect, it } from 'vitest';
import {
  LEGACY_VIEWS,
  PANELS,
  REVIEW_MODES,
  WORKSPACES,
  defaultNav,
  hashPicksIdc,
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
import { LEGACY_LIBRARY_TABS } from '../src/lib/ui/library-route';

function memStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

/** Where an old hash lands on a first run, as the address bar then shows it. */
const landsOn = (hash: string) => navToHash(navFromHash(defaultNav(), hash));

describe('old links (UX spec §3.7)', () => {
  // The Benchmark, Models and Foundation rows of the §3.7 table. `#/benchmark`
  // opens the comparisons list (PR 10). Where the table sends a tab to New
  // comparison or a comparison's tabs, the tab still opens the page that holds
  // the same tool: each has tools the setup does not cover (scoring one case,
  // readers, an import without a comparison, detection, traces on their own).
  // A comparison's Statistics, Subgroups and Report tabs (PR 11) show that
  // comparison's results only, while Leaderboard and Analysis show every result
  // in the profile, so no old tab redirects to a comparison's tab.
  it.each([
    ['#/benchmark', '#/evaluate'],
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
    ['#/models', '#/library/models'],
    ['#/models/registry', '#/library/models'],
    // The Foundation page became Library's list filtered to foundation models (PR 13).
    ['#/models/foundation', '#/library/models?kind=foundation'],
    ['#/foundation', '#/library/models?kind=foundation'],
    ['#/Foundation/', '#/library/models?kind=foundation'],
    ['#/library/foundation', '#/library/models?kind=foundation'],
    ['#/library/registry', '#/library/models'],
    ['#/library/task-models', '#/library/models'],
    ['#/library/encoders', '#/library/models?kind=encoder'],
    // Upper case and a trailing slash, as people type them.
    ['#/Benchmark/Leaderboard', '#/evaluate/leaderboard'],
    ['#/MODELS/', '#/library/models'],
    // The new names.
    ['#/evaluate', '#/evaluate'],
    ['#/evaluate/comparisons', '#/evaluate'],
    ['#/evaluate/list', '#/evaluate'],
    ['#/evaluate/new', '#/evaluate/new/type'],
    ['#/benchmark/new', '#/evaluate/new/type'],
    ['#/evaluate/setup', '#/evaluate/new/type'],
    ['#/evaluate/new-comparison', '#/evaluate/new/type'],
    // A comparison needs its id.
    ['#/evaluate/result', '#/evaluate'],
    ['#/evaluate/statistics', '#/evaluate/leaderboard'],
    ['#/evaluate/report', '#/evaluate/analysis'],
    ['#/evaluate/subgroups', '#/evaluate/analysis'],
    ['#/benchmark/governance', '#/evaluate/analysis'],
    // A comparison's tabs, also under the old workspace name.
    ['#/evaluate/cmp-0123456789abcdef', '#/evaluate/cmp-0123456789abcdef/summary'],
    ['#/evaluate/cmp-0123456789abcdef/statistics', '#/evaluate/cmp-0123456789abcdef/statistics'],
    ['#/benchmark/cmp-0123456789abcdef/subgroups', '#/evaluate/cmp-0123456789abcdef/subgroups'],
    ['#/library', '#/library/models'],
    ['#/library/models', '#/library/models'],
    ['#/library/models?kind=foundation', '#/library/models?kind=foundation'],
    ['#/library/models?kind=vlm,encoder', '#/library/models?kind=foundation'],
    ['#/library/models?kind=segmentation', '#/library/models?kind=segmentation'],
    ['#/library/models?kind=nothing', '#/library/models'],
    // Library's page list (Phase 3): Datasets, and the manifest it holds.
    ['#/library/datasets', '#/library/datasets'],
    ['#/library/Datasets/', '#/library/datasets'],
    ['#/library/manifest', '#/library/datasets'],
    ['#/library/datasets?kind=encoder', '#/library/datasets'],
    ['#/models/datasets', '#/library/datasets'],
    // Label lists moved from Settings › Labels to Library (#94).
    ['#/library/labels', '#/library/labels'],
    ['#/library/label-lists', '#/library/labels'],
    ['#/settings/labels', '#/library/labels'],
    ['#/settings/label-schema', '#/library/labels'],
    // Review (§3.2): the Radiology and Pathology rows, the old tab names
    // Data and Model, and the aliases those tabs answered to.
    ['#/radiology', '#/review/radiology/open'],
    ['#/radiology/data', '#/review/radiology/open'],
    ['#/radiology/model', '#/review/radiology/run'],
    ['#/radiology/segment', '#/review/radiology/segment'],
    ['#/radiology/export', '#/review/radiology/export'],
    ['#/radiology/open', '#/review/radiology/open'],
    ['#/radiology/files', '#/review/radiology/open'],
    ['#/radiology/examples', '#/review/radiology/open'],
    ['#/radiology/idc', '#/review/radiology/open'],
    ['#/radiology/run', '#/review/radiology/run'],
    ['#/radiology/inference', '#/review/radiology/run'],
    ['#/radiology/models', '#/review/radiology/run'],
    ['#/radiology/sam', '#/review/radiology/segment'],
    ['#/radiology/segmentation', '#/review/radiology/segment'],
    ['#/radiology/save', '#/review/radiology/export'],
    ['#/Radiology/Model/', '#/review/radiology/run'],
    ['#/pathology', '#/review/pathology/open'],
    ['#/pathology/slide', '#/review/pathology/open'],
    ['#/pathology/model', '#/review/pathology/run'],
    ['#/pathology/sam', '#/review/pathology/segment'],
    ['#/pathology/tools', '#/review/pathology/segment'],
    ['#/pathology/export', '#/review/pathology/export'],
    // The new addresses.
    ['#/review', '#/review/radiology/open'],
    ['#/review/radiology', '#/review/radiology/open'],
    ['#/review/radiology/data', '#/review/radiology/open'],
    ['#/review/segment', '#/review/radiology/segment'],
    ['#/review/radiology/segment?annotate=1', '#/review/radiology/segment'],
  ])('%s opens %s', (hash, target) => {
    expect(landsOn(hash)).toBe(target);
    // The address is rewritten in place: Back does not return to the old link.
    const nav = navFromHash(defaultNav(), hash);
    expect(historyUpdate(hash, null, nav)).toEqual(hash === target ? null : { mode: 'replace', hash: target });
  });

  it('maps the two renamed workspaces and nothing else', () => {
    expect(LEGACY_VIEWS).toEqual({ benchmark: 'evaluate', models: 'library' });
    for (const ws of Object.values(LEGACY_VIEWS)) expect(WORKSPACES).toContain(ws);
    for (const old of Object.keys(LEGACY_VIEWS)) expect(WORKSPACES as readonly string[]).not.toContain(old);
  });

  // Every tab that exists today, and every other name it answers to, under the old workspace id.
  // The list, the setup and a comparison have addresses of their own (above).
  const ownAddress = (ws: WorkspaceId, tab: string) => ws === 'evaluate' && ['comparisons', 'new', 'result'].includes(tab);
  const oldTabs = Object.entries(LEGACY_VIEWS).flatMap(([old, ws]) =>
    (PANELS[ws] as readonly string[]).filter((tab) => !ownAddress(ws, tab)).flatMap((tab) => [
      [old, ws, tab, tab],
      ...panelAliases(ws, tab as PanelId<typeof ws>).map((alias) => [old, ws, alias, tab]),
    ])
  ) as Array<[string, WorkspaceId, string, string]>;

  it.each(oldTabs)('#/%s/%s opens %s', (old, ws, slug, tab) => {
    const hash = `#/${old}/${slug}`;
    // Library's old tabs open its one list, filtered as the tab was.
    const filter = ws === 'library' ? LEGACY_LIBRARY_TABS[slug] : '';
    const target = `#/${ws}/${tab}${filter ? `?${filter}` : ''}`;
    // Old pages that moved to Monitor are covered above.
    if (navFromHash(defaultNav(), hash).view === 'monitor') return;
    expect(landsOn(hash)).toBe(target);
    expect(landsOn(`#/${ws}/${slug}`)).toBe(target);
  });

  it('covers every tab of Evaluate and Library', () => {
    expect(new Set(oldTabs.map(([, ws, , tab]) => `${ws}/${tab}`))).toEqual(
      new Set([
        ...PANELS.evaluate.filter((t) => !ownAddress('evaluate', t)).map((t) => `evaluate/${t}`),
        ...PANELS.library.map((t) => `library/${t}`),
      ])
    );
  });

  it('an old Benchmark link with no tab opens the comparisons list; other old links keep their last tab', () => {
    const evaluate = navFromHash(navFromHash(defaultNav(), '#/evaluate/traces'), '#/benchmark');
    expect(navToHash(evaluate)).toBe('#/evaluate');
    const library = navFromHash(navFromHash(defaultNav(), '#/library/foundation'), '#/models');
    expect(navToHash(library)).toBe('#/library/models?kind=foundation');
    const rad = navFromHash(navFromHash(defaultNav(), '#/review/radiology/export'), '#/radiology');
    expect(navToHash(rad)).toBe('#/review/radiology/export');
    const path = navFromHash(navFromHash(defaultNav(), '#/review/pathology/run'), '#/pathology');
    expect(navToHash(path)).toBe('#/review/pathology/run');
  });

  it('the old Radiology and Pathology links are rewritten in place, never pushed', () => {
    // A link followed while the app is open: the hashchange handler passes
    // the new state as both previous and next (components/shell/useNav.ts).
    const shown = navFromHash(defaultNav(), '#/evaluate/traces');
    for (const [hash, target] of [
      ['#/radiology/model', '#/review/radiology/run'],
      ['#/pathology', '#/review/pathology/open'],
    ] as const) {
      const next = navFromHash(shown, hash);
      expect(historyUpdate(hash, next, next)).toEqual({ mode: 'replace', hash: target });
    }
  });

  it('still ignores links to nothing', () => {
    const nav = navFromHash(defaultNav(), '#/evaluate/traces');
    expect(navFromHash(nav, '#/benchmarks')).toBe(nav);
    expect(navFromHash(nav, '#/constructor')).toBe(nav);
    expect(navToHash(navFromHash(nav, '#/benchmark/nowhere'))).toBe('#/evaluate/traces');
    expect(navToHash(navFromHash(nav, '#/models/constructor'))).toBe('#/library/models');
  });
});

describe('navigation saved by an older version', () => {
  it('reopens Radiology on the step its old tab became, and Pathology on Open', () => {
    for (const [old, step] of [
      ['data', 'open'],
      ['model', 'run'],
      ['segment', 'segment'],
      ['export', 'export'],
    ] as const) {
      const nav = sanitizeNav({ view: 'radiology', lastWorkspace: 'radiology', panel: { radiology: old, pathology: null } });
      expect(nav.panel.radiology).toBe(step);
      expect(nav.panel.pathology).toBe('open');
      expect(nav.review).toBe('radiology');
      expect(navToHash(nav)).toBe(`#/review/radiology/${step}`);
    }
  });

  it('migrates a whole Radiology and Pathology state, and writes it back under the new names', () => {
    const s = memStore();
    s.setItem(
      'tamias.nav.v1',
      JSON.stringify({
        view: 'pathology',
        lastWorkspace: 'pathology',
        panel: { radiology: 'model', pathology: null, benchmark: 'import', models: 'registry', monitor: 'overview' },
        collapsed: { radiology: false, pathology: true, benchmark: false, models: false, monitor: false },
      })
    );
    const nav = readNav(s);
    expect(nav.view).toBe('pathology');
    expect(nav.review).toBe('pathology');
    expect(nav.panel).toMatchObject({ radiology: 'run', pathology: 'open', evaluate: 'import' });
    // One left-panel state for both viewers: the one shown last wins.
    expect(nav.collapsed).toMatchObject({ radiology: true, pathology: true });
    expect(navToHash(nav)).toBe('#/review/pathology/open');
    storeNav(nav, s);
    const saved = JSON.parse(s.getItem('tamias.nav.v1')!) as { review: string; panel: Record<string, unknown> };
    expect(saved.review).toBe('pathology');
    expect(saved.panel).toMatchObject({ radiology: 'run', pathology: 'open' });
    expect(readNav(s)).toEqual(nav);
  });

  it('knows no viewer other than Radiology and Pathology', () => {
    expect(REVIEW_MODES).toEqual(['radiology', 'pathology']);
    for (const m of REVIEW_MODES) expect(WORKSPACES).toContain(m);
  });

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
    // The Foundation tab is Library's list filtered to foundation models.
    expect(nav.panel).toMatchObject({ radiology: 'export', evaluate: 'traces', library: 'models', monitor: 'alerts' });
    expect(nav.sub.library).toBe('kind=foundation');
    expect(nav.collapsed).toMatchObject({ evaluate: true, library: true, monitor: false });
    expect(navToHash(nav)).toBe('#/library/models?kind=foundation');
    // Written back under the new ids, and read the same way again.
    storeNav(nav, s);
    const saved = JSON.parse(s.getItem('tamias.nav.v1')!) as { view: string; panel: object; collapsed: object };
    expect(saved.view).toBe('library');
    expect(Object.keys(saved.panel)).not.toContain('benchmark');
    expect(Object.keys(saved.collapsed)).not.toContain('models');
    // The old Foundation tab filters the list for that visit only: the filter is not stored.
    expect(saved).not.toHaveProperty(['sub', 'library']);
    const again = readNav(s);
    expect(again.sub.library).toBeUndefined();
    expect(navToHash(again)).toBe('#/library/models');
    expect(again).toEqual({ ...nav, sub: {} });
  });

  it('a kind filter chosen in Library is not stored either', () => {
    const s = memStore();
    const nav = navFromHash(defaultNav(), '#/library/models?kind=encoder');
    expect(nav.sub.library).toBe('kind=encoder');
    storeNav(nav, s);
    expect(readNav(s).sub.library).toBeUndefined();
    expect(readNav(s).view).toBe('library');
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
    expect(nav.panel.evaluate).toBe('comparisons');
    expect(nav.panel.library).toBe('models');
    expect(nav.sub.library).toBeUndefined();
  });
});

describe('links to the public archive (IDC)', () => {
  it.each(['#/radiology/idc', '#/Radiology/IDC', '#/review/radiology/idc', '#/radiology/idc?from=home'])(
    '%s opens Open and asks for the IDC source',
    (hash) => {
      expect(hashPicksIdc(hash)).toBe(true);
      expect(landsOn(hash)).toBe('#/review/radiology/open');
    }
  );

  it.each(['#/radiology', '#/radiology/open', '#/radiology/data', '#/review/radiology/open', '#/pathology/idc', '#/home', ''])(
    '%s does not',
    (hash) => {
      expect(hashPicksIdc(hash)).toBe(false);
    }
  );
});
