import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Term } from '../src/components/ui/Term';
import { termOpenReducer } from '../src/lib/ui/term-open';
import { RankingMetricHeader } from '../src/components/ModelComparePanel';
import { isBuiltinMetric } from '../src/lib/eval/compare-records';
import { term } from '../src/lib/ui/glossary';

/** Term (UX spec 9.1.6): dotted underline, popover on hover and focus. */
/** Server markup with HTML entities decoded, so glossary text can be matched as written. */
function render(...args: Parameters<typeof createElement>): string {
  return renderToStaticMarkup(createElement(...args))
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

describe('Term', () => {
  const html = render(Term, { id: 'hd95', variant: 'short' });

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
    const dice = render(Term, { id: 'dice' });
    expect(dice).toMatch(
      /href="https:\/\/github\.com\/ArioMoniri\/semikap\/blob\/main\/docs\/EVALUATION\.md#/
    );
    expect(html).not.toContain('Learn more');
  });

  it('accepts its own visible text', () => {
    const custom = render(Term, { id: 'dice' }, 'Mean Dice');
    expect(custom).toContain('Mean Dice');
    expect(custom).toContain(term('dice').definition);
  });
});

describe('Term open state', () => {
  const closed = { open: false, pinned: false };
  const run = (...events: Parameters<typeof termOpenReducer>[1][]) =>
    events.reduce(termOpenReducer, closed);

  it('click toggles, so aria-expanded tells the truth', () => {
    expect(run('click').open).toBe(true);
    expect(run('click', 'click').open).toBe(false);
    // Keyboard: focus opens, Enter (a click) keeps it open, Enter again closes.
    expect(run('focus', 'click').open).toBe(true);
    expect(run('focus', 'click', 'click').open).toBe(false);
  });
  it('a tap (enter, focus, click) leaves it open', () => {
    expect(run('enter', 'focus', 'click').open).toBe(true);
  });
  it('hover and focus open; leave, blur and Esc close', () => {
    expect(run('enter').open).toBe(true);
    expect(run('focus').open).toBe(true);
    expect(run('enter', 'leave').open).toBe(false);
    expect(run('focus', 'blur').open).toBe(false);
    expect(run('enter', 'escape').open).toBe(false);
  });
  it('a clicked popover stays open when the pointer leaves, until blur or Esc', () => {
    expect(run('enter', 'click', 'leave').open).toBe(true);
    expect(run('enter', 'click', 'leave', 'blur').open).toBe(false);
    expect(run('click', 'escape').open).toBe(false);
  });
  it('shows when to use the term', () => {
    const dice = render(Term, { id: 'dice' });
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
    const html = renderToStaticMarkup(
      createElement(RankingMetricHeader, { metric: 'dice', label: 'Dice' })
    );
    expect(html).toMatch(/<button/);
    expect(html).toContain('Overlap (Dice)');
    // The runs table and ranking show case means; the answer may show patient means.
    expect(html).toContain('case mean (SD)');
  });
  it('shows a foundation-model metric by its label, without a Term', () => {
    const html = renderToStaticMarkup(
      createElement(RankingMetricHeader, { metric: 'fm:knn:accuracy', label: 'kNN accuracy' })
    );
    expect(html).not.toMatch(/<button/);
    expect(html).toContain('kNN accuracy, mean (SD)');
  });
});
