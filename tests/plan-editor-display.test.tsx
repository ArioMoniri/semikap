/** @jsxRuntime automatic */
/** @jsxImportSource react */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PlanEditor } from '../src/components/evaluate/PlanEditor';
import { readFileSync } from 'node:fs';
import { draftPlan, validatePlan, type AnalysisPlan } from '../src/lib/plan/plan';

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

describe('plan form: the primary endpoint offers only what the plan can compute, in its unit (UI re-check N2)', () => {
  // The HER2 draft the e2e seeds (E3): slide level, ordinal 0, 1+, 2+, 3+.
  const her2 = (JSON.parse(readFileSync('e2e/fixtures/pathology-her2-study.json', 'utf8')) as { draft: { draft: AnalysisPlan } }).draft.draft;
  const options = (html: string) => [...html.matchAll(/<option value="(sensitivity|specificity|false-alarms-per-100|auc|finding-sensitivity|false-findings-per-unit)"[^>]*>([^<]*)<\/option>/g)].map((m) => [m[1], m[2]]);

  it('a slide-level HER2 (ordinal) plan: sensitivity and specificity per slide at the primary cut-off, as the validator allows', () => {
    const html = renderToStaticMarkup(<PlanEditor plan={her2} onChange={() => undefined} />);
    expect(options(html)).toEqual([
      ['sensitivity', 'Sensitivity (slide level, at the primary cut-off)'],
      ['specificity', 'Specificity (slide level, at the primary cut-off)'],
    ]);
    expect(html).not.toContain('exam level');
    for (const metric of ['false-alarms-per-100', 'auc'] as const) {
      const p = { ...her2, endpoints: { ...her2.endpoints, primary: { ...her2.endpoints.primary, metric } } };
      expect(validatePlan(p).some((m) => m.startsWith(`endpoints: ${metric} is for yes/no endpoints`))).toBe(true);
    }
  });

  it('a yes/no plan names its counted unit: exams, slides, or the patients slides are combined into', () => {
    const rad = renderToStaticMarkup(<PlanEditor plan={draftPlan({ ...init, domain: 'radiology' })} onChange={() => undefined} />);
    expect(options(rad).map((o) => o[1])).toEqual(['Sensitivity (exam level)', 'Specificity (exam level)', 'False alarms per 100 exams', 'Area under the ROC curve']);
    const path = draftPlan({ ...init, domain: 'pathology' });
    expect(options(renderToStaticMarkup(<PlanEditor plan={path} onChange={() => undefined} />)).map((o) => o[1])).toEqual([
      'Sensitivity (slide level)',
      'Specificity (slide level)',
      'False alarms per 100 slides',
      'Area under the ROC curve',
    ]);
    const patients = { ...path, aggregation: { to: 'patient' as const, rule: 'max' as const } };
    expect(options(renderToStaticMarkup(<PlanEditor plan={patients} onChange={() => undefined} />)).map((o) => o[1])[0]).toBe('Sensitivity (patient level)');
  });
});
