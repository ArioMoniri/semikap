/** @jsxRuntime automatic */
/** @jsxImportSource react */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PlanEditor } from '../src/components/evaluate/PlanEditor';
import { draftPlan } from '../src/lib/plan/plan';

// The plan's slide display setting (#286) is set in the plan form, for pathology only.
const init = {
  title: 'Colon biopsy triage',
  intendedUse: 'Flag H&E colon slides for priority review.',
  population: { description: 'Slides', sites: ['site-1'] },
  products: [{ id: 'A', name: 'Product A', version: '1.0' }],
  productUnderTest: 'A',
};

describe('plan form: slides shown', () => {
  it('a pathology plan offers "As stored" and "Through the slide\'s colour profile"', () => {
    const plan = { ...draftPlan({ ...init, domain: 'pathology' }), slideDisplay: { colourProfile: 'applied' as const } };
    const html = renderToStaticMarkup(<PlanEditor plan={plan} onChange={() => undefined} />);
    expect(html).toContain('Slides shown');
    expect(html).toContain('As stored');
    expect(html).toMatch(/<option value="applied" selected="">Through the slide(&#x27;|')s colour profile<\/option>/);
  });

  it('a radiology plan has no such field', () => {
    const html = renderToStaticMarkup(<PlanEditor plan={draftPlan({ ...init, domain: 'radiology' })} onChange={() => undefined} />);
    expect(html).not.toContain('Slides shown');
  });
});
