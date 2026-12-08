import { describe, expect, it } from 'vitest';
import {
  PANELS,
  REVIEW_MODES,
  REVIEW_STEPS,
  WORKSPACES,
  closeSettings,
  defaultNav,
  hashAsksAnnotate,
  historyUpdate,
  navFromHash,
  navToHash,
  parseHash,
  readNav,
  sanitizeNav,
  selectPanel,
  selectView,
  setPanel,
  storeNav,
  viewForShortcut,
  workspaceShortcut,
} from '../src/lib/ui/workspace';

function memStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

describe('workspace navigation', () => {
  it('has five workspaces, each with a valid default panel', () => {
    // Monitor came last so Alt+Shift+1…4 keep their meaning; the rail shows it after Evaluate.
    expect(WORKSPACES).toEqual(['radiology', 'pathology', 'evaluate', 'library', 'monitor']);
    expect(PANELS.monitor).toEqual(['overview', 'agreement', 'inputs', 'alerts', 'subgroups']);
    expect(PANELS.evaluate).not.toContain('monitoring');
    const nav = defaultNav();
    // Home is a view, not a workspace: it has no panels and no shortcut digit.
    expect(nav.view).toBe('home');
    for (const ws of WORKSPACES) {
      const p = nav.panel[ws];
      if (PANELS[ws].length) expect(PANELS[ws]).toContain(p);
      else expect(p).toBeNull();
    }
  });

  it('switches workspace, keeping each workspace panel state', () => {
    let nav = selectPanel(defaultNav(), 'radiology', 'export');
    nav = selectView(nav, 'evaluate');
    expect(nav.view).toBe('evaluate');
    nav = selectPanel(nav, 'evaluate', 'traces');
    nav = selectPanel(nav, 'monitor', 'alerts');
    nav = selectView(nav, 'radiology');
    expect(nav.panel.radiology).toBe('export');
    expect(nav.panel.evaluate).toBe('traces');
    expect(nav.panel.monitor).toBe('alerts');
  });

  it('clicking the active workspace toggles its left panel only', () => {
    // First run shows Home; the first click opens Radiology, the second toggles it.
    let nav = selectView(selectView(defaultNav(), 'radiology'), 'radiology');
    expect(nav.collapsed.radiology).toBe(true);
    expect(nav.view).toBe('radiology');
    nav = selectView(nav, 'evaluate');
    expect(nav.collapsed.evaluate).toBe(false);
    nav = selectView(nav, 'radiology');
    expect(nav.collapsed.radiology).toBe(true);
    nav = selectView(nav, 'radiology');
    expect(nav.collapsed.radiology).toBe(false);
  });

  it('opening a panel expands a collapsed workspace', () => {
    let nav = selectView(selectView(defaultNav(), 'radiology'), 'radiology');
    expect(nav.collapsed.radiology).toBe(true);
    nav = selectPanel(nav, 'radiology', 'run');
    expect(nav.collapsed.radiology).toBe(false);
    expect(nav.panel.radiology).toBe('run');
  });

  it('Settings remembers where it was opened from', () => {
    let nav = selectView(defaultNav(), 'evaluate');
    nav = selectView(nav, 'settings');
    expect(nav.view).toBe('settings');
    expect(closeSettings(nav).view).toBe('evaluate');
    expect(selectView(nav, 'settings').view).toBe('evaluate');
  });

  it('persists and restores, ignoring unknown or corrupt values', () => {
    const s = memStore();
    const nav = selectPanel(selectView(defaultNav(), 'library'), 'evaluate', 'traces');
    storeNav(nav, s);
    expect(readNav(s)).toEqual(nav);
    s.setItem('tamias.nav.v1', '{not json');
    expect(readNav(s)).toEqual(defaultNav());
    const odd = sanitizeNav({ view: 'billing', panel: { evaluate: 'nope', radiology: 'segment' }, collapsed: { library: 'yes' } });
    expect(odd.view).toBe('home');
    // Evaluate opens on its comparisons list.
    expect(odd.panel.evaluate).toBe('comparisons');
    expect(odd.panel.radiology).toBe('segment');
    expect(odd.collapsed.library).toBe(false);
  });

  it('maps the URL hash both ways', () => {
    expect(parseHash('#/monitor/alerts')).toEqual({ view: 'monitor', panel: 'alerts' });
    expect(parseHash('#/nowhere')).toBeNull();
    expect(parseHash('#/foundation')).toEqual({ view: 'library', panel: 'models' });
    expect(parseHash('')).toBeNull();
    const nav = navFromHash(defaultNav(), '#/monitor/inputs');
    expect(nav.view).toBe('monitor');
    expect(nav.panel.monitor).toBe('inputs');
    expect(navToHash(nav)).toBe('#/monitor/inputs');
    expect(navToHash(navFromHash(defaultNav(), '#/monitor'))).toBe('#/monitor/overview');
    expect(navFromHash(defaultNav(), '#/evaluate/bogus').panel.evaluate).toBe('comparisons');
    expect(navToHash(navFromHash(defaultNav(), '#/pathology'))).toBe('#/review/pathology/open');
    expect(navToHash(navFromHash(defaultNav(), '#/settings'))).toBe('#/settings/general');
  });

  describe('Home', () => {
    it('is where a first run lands: no hash and nothing stored', () => {
      const s = memStore();
      expect(readNav(s).view).toBe('home');
      expect(navFromHash(readNav(s), '').view).toBe('home');
      expect(navToHash(navFromHash(readNav(s), ''))).toBe('#/home');
    });

    it('the hash wins over first run and over what is stored', () => {
      const s = memStore();
      expect(navFromHash(readNav(s), '#/evaluate/traces').view).toBe('evaluate');
      storeNav(selectView(defaultNav(), 'library'), s);
      expect(navFromHash(readNav(s), '#/pathology').view).toBe('pathology');
      expect(navFromHash(readNav(s), '#/home').view).toBe('home');
    });

    it('a returning user lands where they left off', () => {
      const s = memStore();
      storeNav(selectPanel(defaultNav(), 'evaluate', 'leaderboard'), s);
      const nav = navFromHash(readNav(s), '');
      expect(nav.view).toBe('evaluate');
      expect(navToHash(nav)).toBe('#/evaluate/leaderboard');
      // Navigation stored by an older version (before Home) still restores.
      s.setItem('tamias.nav.v1', JSON.stringify({ view: 'radiology', lastWorkspace: 'radiology' }));
      expect(readNav(s).view).toBe('radiology');
      // Home itself is remembered like any view.
      storeNav(selectView(selectView(defaultNav(), 'library'), 'home'), s);
      expect(readNav(s).view).toBe('home');
    });

    it('parses #/home and writes it back', () => {
      expect(parseHash('#/home')).toEqual({ view: 'home', panel: null });
      expect(parseHash('#/Home')).toBeNull();
      const nav = navFromHash(navFromHash(defaultNav(), '#/evaluate/traces'), '#/home');
      expect(nav.view).toBe('home');
      // The workspace panels are kept for the next visit.
      expect(nav.panel.evaluate).toBe('traces');
      expect(navToHash(nav)).toBe('#/home');
      expect(navToHash(navFromHash(defaultNav(), '#/home/anything'))).toBe('#/home');
    });

    it('the rail goes Home; Home has no panel to collapse', () => {
      let nav = selectView(defaultNav(), 'radiology');
      nav = selectView(nav, 'home');
      expect(nav.view).toBe('home');
      const again = selectView(nav, 'home');
      expect(again.view).toBe('home');
      expect(again.collapsed).toEqual(nav.collapsed);
      expect(historyUpdate('#/home', nav, again)).toBeNull();
    });

    it('Settings opened from Home goes back to Home', () => {
      const nav = selectView(selectView(defaultNav(), 'home'), 'settings');
      expect(closeSettings(nav).view).toBe('home');
      expect(selectView(nav, 'settings').view).toBe('home');
      expect(sanitizeNav({ view: 'settings', lastWorkspace: 'home' }).lastWorkspace).toBe('home');
    });

    it('has no Alt+Shift digit', () => {
      const base = { altKey: true, shiftKey: true, ctrlKey: false, metaKey: false, targetIsEditable: false };
      for (let d = 0; d <= 9; d++) expect(viewForShortcut({ ...base, code: `Digit${d}` })).not.toBe('home');
    });
  });

  it('maps Alt+Shift+digit to a view, but never while typing', () => {
    const base = { altKey: true, shiftKey: true, ctrlKey: false, metaKey: false, targetIsEditable: false };
    expect(viewForShortcut({ ...base, code: 'Digit1' })).toBe('radiology');
    expect(viewForShortcut({ ...base, code: 'Digit2' })).toBe('pathology');
    expect(viewForShortcut({ ...base, code: 'Digit3' })).toBe('evaluate');
    expect(viewForShortcut({ ...base, code: 'Digit4' })).toBe('library');
    expect(viewForShortcut({ ...base, code: 'Digit5' })).toBe('monitor');
    expect(viewForShortcut({ ...base, code: 'Digit0' })).toBe('settings');
    expect(viewForShortcut({ ...base, code: 'Digit6' })).toBeNull();
    expect(viewForShortcut({ ...base, code: 'Digit5', targetIsEditable: true })).toBeNull();
    expect(workspaceShortcut('monitor')).toBe('Alt+Shift+5');
    expect(workspaceShortcut('library')).toBe('Alt+Shift+4');
    expect(viewForShortcut({ ...base, code: 'Digit2', targetIsEditable: true })).toBeNull();
    expect(viewForShortcut({ ...base, altKey: false, code: 'Digit2' })).toBeNull();
  });

  it('leaves Alt+digit alone: browsers on Linux and Windows switch tabs with it', () => {
    const plain = { altKey: true, shiftKey: false, ctrlKey: false, metaKey: false, targetIsEditable: false };
    expect(viewForShortcut({ ...plain, code: 'Digit1' })).toBeNull();
    expect(viewForShortcut({ ...plain, shiftKey: true, ctrlKey: true, code: 'Digit1' })).toBeNull();
  });

  it('a finished run can change the Radiology panel without changing the view', () => {
    const nav = selectView(defaultNav(), 'evaluate');
    const next = setPanel(nav, 'radiology', 'export');
    expect(next.view).toBe('evaluate');
    expect(next.panel.radiology).toBe('export');
    expect(next.collapsed).toEqual(nav.collapsed);
    expect(next.lastWorkspace).toBe('evaluate');
  });

  it('accepts readable aliases for panel slugs', () => {
    expect(navFromHash(defaultNav(), '#/evaluate/classification').panel.evaluate).toBe('tasks');
    expect(navFromHash(defaultNav(), '#/evaluate/detection').panel.evaluate).toBe('tasks');
    expect(navFromHash(defaultNav(), '#/evaluate/governance').panel.evaluate).toBe('analysis');
    expect(navFromHash(defaultNav(), '#/evaluate/compare').panel.evaluate).toBe('leaderboard');
    expect(navFromHash(defaultNav(), '#/evaluate/results').panel.evaluate).toBe('import');
    expect(navFromHash(defaultNav(), '#/radiology/sam').panel.radiology).toBe('segment');
    expect(navFromHash(defaultNav(), '#/radiology/inference').panel.radiology).toBe('run');
    expect(navFromHash(defaultNav(), '#/review/radiology/data').panel.radiology).toBe('open');
    expect(navFromHash(defaultNav(), '#/review/pathology/tools').panel.pathology).toBe('segment');
    expect(navFromHash(defaultNav(), '#/library/task-models').panel.library).toBe('models');
    expect(navFromHash(defaultNav(), '#/library/foundation-models').sub.library).toBe('kind=foundation');
    expect(navFromHash(defaultNav(), '#/monitor/stop-rules').panel.monitor).toBe('alerts');
    expect(navFromHash(defaultNav(), '#/monitor/drift').panel.monitor).toBe('inputs');
    expect(navFromHash(defaultNav(), '#/monitor/Monitoring').panel.monitor).toBe('agreement');
  });

  describe('old Monitoring links (UX spec §3.7)', () => {
    it.each([
      ['#/benchmark/monitoring', 'agreement'],
      ['#/benchmark/Monitoring', 'agreement'],
      ['#/benchmark/monitoring/extra', 'agreement'],
      ['#/benchmark/drift', 'inputs'],
      ['#/benchmark/stop-rules', 'alerts'],
      // Top-level names someone might type.
      ['#/monitoring', 'agreement'],
      ['#/Monitoring/', 'agreement'],
      ['#/drift', 'inputs'],
      ['#/stop-rules', 'alerts'],
    ] as const)('%s opens Monitor › %s', (hash, panel) => {
      const nav = navFromHash(defaultNav(), hash);
      expect(nav.view).toBe('monitor');
      expect(nav.lastWorkspace).toBe('monitor');
      expect(nav.panel.monitor).toBe(panel);
      // The address is rewritten in place, not pushed.
      expect(historyUpdate(hash, null, nav)).toEqual({ mode: 'replace', hash: `#/monitor/${panel}` });
    });

    it('sends the other Benchmark pages to the same page in Evaluate', () => {
      const nav = navFromHash(defaultNav(), '#/benchmark/leaderboard');
      expect(nav.view).toBe('evaluate');
      expect(nav.panel.evaluate).toBe('leaderboard');
    });

    it('reopens Monitoring stored by an older version in Monitor', () => {
      const s = memStore();
      s.setItem('tamias.nav.v1', JSON.stringify({ view: 'benchmark', lastWorkspace: 'benchmark', panel: { benchmark: 'monitoring' } }));
      const nav = readNav(s);
      expect(nav.view).toBe('monitor');
      expect(nav.panel.monitor).toBe('agreement');
      expect(nav.panel.evaluate).toBe('comparisons');
      const fromSettings = sanitizeNav({ view: 'settings', lastWorkspace: 'benchmark', panel: { benchmark: 'monitoring' } });
      expect(fromSettings.view).toBe('settings');
      expect(fromSettings.lastWorkspace).toBe('monitor');
      // Benchmark stored on another page opens that page in Evaluate.
      const traces = sanitizeNav({ view: 'benchmark', panel: { benchmark: 'traces' } });
      expect(traces.view).toBe('evaluate');
      expect(traces.panel.evaluate).toBe('traces');
    });
  });

  describe('Review (UX spec §3.2)', () => {
    it('has two viewers with the same four steps', () => {
      expect(REVIEW_MODES).toEqual(['radiology', 'pathology']);
      expect(REVIEW_STEPS).toEqual(['open', 'run', 'segment', 'export']);
      expect(PANELS.radiology).toEqual(REVIEW_STEPS);
      expect(PANELS.pathology).toEqual(REVIEW_STEPS);
      expect(defaultNav().panel).toMatchObject({ radiology: 'open', pathology: 'open' });
      expect(defaultNav().review).toBe('radiology');
    });

    it('addresses name the viewer and the step', () => {
      expect(parseHash('#/review/pathology/run')).toEqual({ view: 'pathology', panel: 'run' });
      expect(parseHash('#/Review/Radiology/Export')).toEqual({ view: 'radiology', panel: 'Export' });
      expect(navToHash(navFromHash(defaultNav(), '#/Review/Radiology/Export'))).toBe('#/review/radiology/export');
      expect(navToHash(navFromHash(defaultNav(), '#/review/pathology'))).toBe('#/review/pathology/open');
      // The Annotate link lands on Segment; its query focuses the label list chooser (hashAsksAnnotate).
      expect(navToHash(navFromHash(defaultNav(), '#/review/radiology/segment?annotate=1'))).toBe(
        '#/review/radiology/segment'
      );
      expect(hashAsksAnnotate('#/review/radiology/segment?annotate=1')).toBe(true);
      expect(hashAsksAnnotate('#/review/radiology/annotate')).toBe(true);
      expect(hashAsksAnnotate('#/review/radiology/segment')).toBe(false);
      expect(hashAsksAnnotate('#/review/pathology/segment?annotate=1')).toBe(false);
    });

    it('#/review alone, or with a step only, opens the viewer used last', () => {
      expect(parseHash('#/review')).toEqual({ view: 'review', panel: null });
      expect(navToHash(navFromHash(defaultNav(), '#/review'))).toBe('#/review/radiology/open');
      let nav = selectPanel(defaultNav(), 'pathology', 'segment');
      nav = selectView(nav, 'evaluate');
      expect(nav.review).toBe('pathology');
      expect(navToHash(navFromHash(nav, '#/review'))).toBe('#/review/pathology/segment');
      expect(navToHash(navFromHash(nav, '#/review/export'))).toBe('#/review/pathology/export');
      expect(navToHash(navFromHash(nav, '#/review/nowhere'))).toBe('#/review/pathology/segment');
    });

    it('each viewer keeps its own step', () => {
      let nav = selectPanel(defaultNav(), 'radiology', 'export');
      nav = selectPanel(nav, 'pathology', 'run');
      nav = selectView(nav, 'radiology');
      expect(navToHash(nav)).toBe('#/review/radiology/export');
      nav = selectView(nav, 'pathology');
      expect(navToHash(nav)).toBe('#/review/pathology/run');
    });

    it('the two viewers share one left panel, so switching never moves the layout', () => {
      let nav = selectView(selectView(defaultNav(), 'radiology'), 'radiology');
      expect(nav.collapsed).toMatchObject({ radiology: true, pathology: true });
      nav = selectView(nav, 'pathology');
      expect(nav.view).toBe('pathology');
      expect(nav.collapsed).toMatchObject({ radiology: true, pathology: true });
      nav = selectPanel(nav, 'pathology', 'export');
      expect(nav.collapsed).toMatchObject({ radiology: false, pathology: false });
      // Other workspaces keep their own.
      nav = selectView(selectView(nav, 'evaluate'), 'evaluate');
      expect(nav.collapsed).toMatchObject({ evaluate: true, radiology: false, pathology: false });
    });

    it('remembers the viewer used last, and reads it back', () => {
      const s = memStore();
      storeNav(selectView(selectView(defaultNav(), 'pathology'), 'settings'), s);
      const nav = readNav(s);
      expect(nav.review).toBe('pathology');
      expect(closeSettings(nav).view).toBe('pathology');
      expect(sanitizeNav({ view: 'evaluate', review: 'pathology' }).review).toBe('pathology');
      expect(sanitizeNav({ view: 'evaluate', review: 'dermatology' }).review).toBe('radiology');
      // The view shown wins over a stale value.
      expect(sanitizeNav({ view: 'radiology', review: 'pathology' }).review).toBe('radiology');
    });

    it('Alt+Shift+1 and +2 still open Radiology and Pathology', () => {
      const base = { altKey: true, shiftKey: true, ctrlKey: false, metaKey: false, targetIsEditable: false };
      expect(viewForShortcut({ ...base, code: 'Digit1' })).toBe('radiology');
      expect(viewForShortcut({ ...base, code: 'Digit2' })).toBe('pathology');
      expect(workspaceShortcut('radiology')).toBe('Alt+Shift+1');
      expect(workspaceShortcut('pathology')).toBe('Alt+Shift+2');
    });
  });

  describe('history', () => {
    const at = (hash: string) => navFromHash(defaultNav(), hash);

    it('pushes an entry when the view or panel changes', () => {
      const prev = at('#/review/radiology/open');
      expect(historyUpdate('#/review/radiology/open', prev, selectView(prev, 'evaluate'))).toEqual({
        mode: 'push',
        hash: '#/evaluate',
      });
      expect(historyUpdate('#/review/radiology/open', prev, selectPanel(prev, 'radiology', 'export'))).toEqual({
        mode: 'push',
        hash: '#/review/radiology/export',
      });
      // Switching viewer inside Review is a new entry too.
      expect(historyUpdate('#/review/radiology/open', prev, selectView(prev, 'pathology'))).toEqual({
        mode: 'push',
        hash: '#/review/pathology/open',
      });
    });

    it('collapsing a panel does not add an entry', () => {
      const prev = at('#/review/radiology/open');
      expect(historyUpdate('#/review/radiology/open', prev, selectView(prev, 'radiology'))).toBeNull();
    });

    it('replaces a missing or non-canonical hash instead of pushing', () => {
      const nav = defaultNav();
      expect(historyUpdate('', null, nav)).toEqual({ mode: 'replace', hash: '#/home' });
      expect(historyUpdate('', null, at('#/radiology'))).toEqual({ mode: 'replace', hash: '#/review/radiology/open' });
      expect(historyUpdate('#/evaluate/classification', null, at('#/evaluate/classification'))).toEqual({
        mode: 'replace',
        hash: '#/evaluate/tasks',
      });
    });

    it('rewrites a bad hash to the current view', () => {
      const nav = at('#/monitor/agreement');
      expect(navFromHash(nav, '#/nonsense')).toBe(nav);
      expect(historyUpdate('#/nonsense', nav, nav)).toEqual({ mode: 'replace', hash: '#/monitor/agreement' });
    });

    it('does nothing when the hash already matches (back and forward)', () => {
      const nav = at('#/library/models?kind=foundation');
      expect(historyUpdate('#/library/models?kind=foundation', nav, nav)).toBeNull();
    });
  });
});
