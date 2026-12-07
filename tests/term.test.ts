import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Term } from '../src/components/ui/Term';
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
