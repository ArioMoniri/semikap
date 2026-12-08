/**
 * Evaluate's addresses (UX spec §3.3, §3.7): the comparisons list, the four
 * setup steps and a saved comparison, both ways between hash and state, kept
 * across a reload, and pushed to history so Back goes to the previous step.
 */
import { describe, expect, it } from 'vitest';
import {
  SETUP_STEPS,
  isComparisonId,
  newComparisonId,
  parseSetupPath,
  setupPath,
  stepNumber,
} from '../src/lib/ui/evaluate-route';
import {
  defaultNav,
  historyUpdate,
  isRoutePanel,
  navFromHash,
  navToHash,
  readNav,
  sanitizeNav,
  selectPanel,
  selectRoute,
  storeNav,
} from '../src/lib/ui/workspace';
import { goTo, panelNav } from '../src/lib/ui/commands';

const at = (hash: string) => navFromHash(defaultNav(), hash);
const landsOn = (hash: string) => navToHash(at(hash));

describe('setup steps in the address', () => {
  it('names four steps, in order', () => {
    expect(SETUP_STEPS).toEqual(['type', 'cases', 'models', 'review']);
    expect(stepNumber('models')).toBe(3);
  });

  it('reads the step and the starting choices, dropping anything unknown', () => {
    expect(parseSetupPath('models')).toEqual({ step: 'models', query: {} });
    expect(parseSetupPath('cases?source=import')).toEqual({ step: 'cases', query: { source: 'import' } });
    expect(parseSetupPath('Cases?source=IMPORT&x=1&source2=a')).toEqual({ step: 'cases', query: { source: 'import' } });
    expect(parseSetupPath('type?kind=traces')).toEqual({ step: 'type', query: { kind: 'traces' } });
    // A malformed escape in a pasted link is ignored, not thrown.
    expect(parseSetupPath('cases?source=%E0%A4%A&kind=segmentation')).toEqual({ step: 'cases', query: { kind: 'segmentation' } });
    expect(parseSetupPath('review?example=segmentation')).toEqual({ step: 'review', query: { example: 'segmentation' } });
    expect(parseSetupPath('cases?source=ftp')).toEqual({ step: 'cases', query: {} });
    expect(parseSetupPath('nowhere')).toEqual({ step: 'type', query: {} });
    expect(parseSetupPath('')).toEqual({ step: 'type', query: {} });
    expect(parseSetupPath(null)).toEqual({ step: 'type', query: {} });
  });

  it('writes a step back', () => {
    expect(setupPath('models')).toBe('models');
    expect(setupPath('cases', { source: 'import' })).toBe('cases?source=import');
  });
});

describe('comparison ids', () => {
  it('are cmp- and 16 hex digits, and nothing else looks like one', () => {
    const id = newComparisonId();
    expect(id).toMatch(/^cmp-[0-9a-f]{16}$/);
    expect(isComparisonId(id)).toBe(true);
    expect(newComparisonId(() => new Uint8Array([0, 1, 2, 255, 4, 5, 6, 7]))).toBe('cmp-000102ff04050607');
    for (const bad of ['cmp-', 'cmp-ABC12345', 'leaderboard', 'cmp-12/34', 'cmp-1234567'])
      expect(isComparisonId(bad), bad).toBe(false);
  });
});

describe('Evaluate addresses', () => {
  it('#/evaluate is the comparisons list', () => {
    const nav = at('#/evaluate');
    expect(nav.view).toBe('evaluate');
    expect(nav.panel.evaluate).toBe('comparisons');
    expect(navToHash(nav)).toBe('#/evaluate');
    // Even after another tab was open.
    expect(navToHash(navFromHash(at('#/evaluate/traces'), '#/evaluate'))).toBe('#/evaluate');
  });

  it('#/evaluate/new/<step> is that step of the setup; an unknown step is the first', () => {
    for (const step of SETUP_STEPS) {
      const nav = at(`#/evaluate/new/${step}`);
      expect(nav.panel.evaluate).toBe('new');
      expect(nav.sub.evaluate).toBe(step);
      expect(navToHash(nav)).toBe(`#/evaluate/new/${step}`);
    }
    expect(landsOn('#/evaluate/new')).toBe('#/evaluate/new/type');
    expect(landsOn('#/evaluate/new/nowhere')).toBe('#/evaluate/new/type');
    expect(landsOn('#/evaluate/New/Models')).toBe('#/evaluate/new/models');
  });

  it('keeps the starting choices of §3.7 links', () => {
    expect(landsOn('#/evaluate/new/cases?source=import')).toBe('#/evaluate/new/cases?source=import');
    expect(landsOn('#/evaluate/new/type?kind=traces')).toBe('#/evaluate/new/type?kind=traces');
    expect(landsOn('#/evaluate/new?kind=traces')).toBe('#/evaluate/new/type?kind=traces');
    expect(landsOn('#/evaluate/new/cases?bogus=1')).toBe('#/evaluate/new/cases');
  });

  it('#/evaluate/<id> is a saved comparison', () => {
    const nav = at('#/evaluate/cmp-0123456789abcdef');
    expect(nav.panel.evaluate).toBe('result');
    expect(nav.sub.evaluate).toBe('cmp-0123456789abcdef');
    expect(navToHash(nav)).toBe('#/evaluate/cmp-0123456789abcdef');
    expect(landsOn('#/benchmark/cmp-0123456789abcdef')).toBe('#/evaluate/cmp-0123456789abcdef');
  });

  it('the old tabs keep their addresses, and leaving the setup drops its step', () => {
    const nav = at('#/evaluate/new/models');
    const tab = selectPanel(nav, 'evaluate', 'leaderboard');
    expect(navToHash(tab)).toBe('#/evaluate/leaderboard');
    expect(tab.sub.evaluate).toBeUndefined();
    expect(navToHash(selectPanel(tab, 'evaluate', 'new'))).toBe('#/evaluate/new/type');
  });

  it('a step change is a history entry, so Back returns to the previous step', () => {
    const prev = at('#/evaluate/new/cases');
    const next = selectRoute(prev, 'evaluate', 'new', 'models');
    expect(historyUpdate('#/evaluate/new/cases', prev, next)).toEqual({ mode: 'push', hash: '#/evaluate/new/models' });
  });

  it('a route with a bad sub-path falls back', () => {
    expect(navToHash(selectRoute(defaultNav(), 'evaluate', 'result', 'nope'))).toBe('#/evaluate');
    expect(navToHash(selectRoute(defaultNav(), 'evaluate', 'new', 'nope'))).toBe('#/evaluate/new/type');
  });

  it('is kept in stored navigation, so a reload returns to the same step or comparison', () => {
    const m = new Map<string, string>();
    const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    const nav = at('#/evaluate/new/models');
    storeNav(nav, s);
    expect(readNav(s)).toEqual(nav);
    expect(navToHash(sanitizeNav({ view: 'evaluate', panel: { evaluate: 'result' }, sub: { evaluate: 'x' } }))).toBe('#/evaluate');
    expect(navToHash(sanitizeNav({ view: 'evaluate', panel: { evaluate: 'new' }, sub: { evaluate: 'bogus' } }))).toBe(
      '#/evaluate/new/type'
    );
  });

  it('the setup and a comparison are not pages in the Evaluate list; the list is the first', () => {
    expect(isRoutePanel('evaluate', 'new')).toBe(true);
    expect(isRoutePanel('evaluate', 'result')).toBe(true);
    expect(isRoutePanel('evaluate', 'leaderboard')).toBe(false);
    const ids = panelNav('evaluate').map((p) => p.id);
    expect(ids[0]).toBe('comparisons');
    expect(ids).not.toContain('new');
    expect(ids).not.toContain('result');
  });

  it('commands open a step or a comparison', () => {
    expect(navToHash(goTo(defaultNav(), { view: 'evaluate', panel: 'new' }))).toBe('#/evaluate/new/type');
    expect(navToHash(goTo(defaultNav(), { view: 'evaluate', panel: 'new', sub: 'review?example=segmentation' }))).toBe(
      '#/evaluate/new/review?example=segmentation'
    );
    expect(navToHash(goTo(defaultNav(), { view: 'evaluate', panel: 'result', sub: 'cmp-0123456789abcdef' }))).toBe(
      '#/evaluate/cmp-0123456789abcdef'
    );
    expect(navToHash(goTo(defaultNav(), { view: 'evaluate', panel: 'result' }))).toBe('#/evaluate');
  });
});
