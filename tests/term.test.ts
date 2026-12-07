import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Term, termOpenReducer } from '../src/components/ui/Term';
import { RankingMetricHeader } from '../src/components/ModelComparePanel';
import { isBuiltinMetric } from '../src/lib/eval/compare-records';
import { term } from '../src/lib/ui/glossary';

/** Term (UX spec 9.1.6): dotted underline, popover on hover and focus. */
describe('Term', () => {
  const html = renderToStaticMarkup(createElement(Term, { id: 'hd95', variant: 'short' }));

  it('is a button with the plain label and the technical name', () => {
    expect(html).toMatch(/<button[^>]*type="button"/);
    expect(html).toContain('Boundary error (HD95, mm)');
  });

  it('has a dotted underline', () => {
    expect(html).toMatch(/decoration-dotted/);
  });

  it('describes itself with the popover text, which is closed at first', () => {
    const describedBy = /aria-describedby="([^"]+)"/.exec(html)?.[1];
    expect(describedBy).toBeTruthy();
    const tip = new RegExp(`<span[^>]*id="${describedBy}"[^>]*>`).exec(html)?.[0];
    expect(tip).toMatch(/role="tooltip"/);
    // Closed: the popover is hidden, but hidden text still describes the button.
    expect(html).toMatch(/<span hidden=""[^>]*>\s*<span role="tooltip"/);
    expect(html).toContain(term('hd95').definition);
    expect(html).toContain('Lower is better');
    expect(html).toMatch(/aria-expanded="false"/);
  });

  it('links to the docs when the term has an anchor', () => {
    const dice = renderToStaticMarkup(createElement(Term, { id: 'dice' }));
    expect(dice).toMatch(/href="https:\/\/github\.com\/ArioMoniri\/semikap\/blob\/main\/docs\/EVALUATION\.md#/);
    expect(html).not.toContain('Learn more');
  });

  it('accepts its own visible text', () => {
    const custom = renderToStaticMarkup(createElement(Term, { id: 'dice' }, 'Mean Dice'));
    expect(custom).toContain('Mean Dice');
    expect(custom).toContain(term('dice').definition);
  });
});

describe('Term open state', () => {
  it('click toggles, so aria-expanded tells the truth', () => {
    expect(termOpenReducer(false, 'click')).toBe(true);
    expect(termOpenReducer(true, 'click')).toBe(false);
  });
  it('hover and focus open; leave, blur and Esc close', () => {
    expect(termOpenReducer(false, 'enter')).toBe(true);
    expect(termOpenReducer(false, 'focus')).toBe(true);
    expect(termOpenReducer(true, 'leave')).toBe(false);
    expect(termOpenReducer(true, 'blur')).toBe(false);
    expect(termOpenReducer(true, 'escape')).toBe(false);
  });
  it('shows when to use the term', () => {
    const dice = renderToStaticMarkup(createElement(Term, { id: 'dice' }));
    expect(dice).toContain(term('dice').whenToUse!);
  });
});

describe('ranking metric header', () => {
  it('knows the built-in metrics', () => {
    expect(isBuiltinMetric('dice')).toBe(true);
    expect(isBuiltinMetric('brier')).toBe(true);
    expect(isBuiltinMetric('fm:knn:accuracy')).toBe(false);
  });
  it('explains a built-in metric with a Term', () => {
    const html = renderToStaticMarkup(createElement(RankingMetricHeader, { metric: 'dice', label: 'Dice' }));
    expect(html).toMatch(/<button/);
    expect(html).toContain('Overlap (Dice)');
    expect(html).toContain('mean (SD)');
  });
  it('shows a foundation-model metric by its label, without a Term', () => {
    const html = renderToStaticMarkup(createElement(RankingMetricHeader, { metric: 'fm:knn:accuracy', label: 'kNN accuracy' }));
    expect(html).not.toMatch(/<button/);
    expect(html).toContain('kNN accuracy, mean (SD)');
  });
});
