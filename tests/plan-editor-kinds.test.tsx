/** @jsxRuntime automatic */
/** @jsxImportSource react */
/**
 * The plan form shows each plan kind's fields as boxes (#258): the scored
 * endpoint (continuous and ordinal, readers), cell detection by class and
 * slide QC, filled in from the plan, as the e2e fixtures hold them.
 */
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PlanEditor } from '../src/components/evaluate/PlanEditor';
import { draftPlan, type AnalysisPlan } from '../src/lib/plan/plan';

type Fixture = { draft?: { draft: AnalysisPlan }; study?: { versions: { plan: AnalysisPlan }[] } };
const fixture = (name: string) => JSON.parse(readFileSync(`e2e/fixtures/${name}.json`, 'utf8')) as Fixture;
const render = (plan: AnalysisPlan, props: { canChangeDomain?: boolean; editProducts?: boolean } = {}) => renderToStaticMarkup(<PlanEditor plan={plan} onChange={() => undefined} {...props} />);
/** The value of the text box under a label. */
const box = (html: string, label: string) => new RegExp(`<span[^>]*>${label.replace(/[()]/g, '\\$&')}</span><input[^>]*value="([^"]*)"`).exec(html)?.[1];

describe('plan form: each plan kind as boxes', () => {
  it('Ki-67 (continuous): marker, clone, guideline, cut-offs with the primary one, differences, region', () => {
    const html = render(fixture('pathology-ki67-study').draft!.draft);
    expect(html).toContain('Scoring settings');
    expect(html).toMatch(/<option value="scored" selected="">Scored, at cut-offs/);
    expect(html).toMatch(/<option value="ki67" selected="">Ki-67<\/option>/);
    expect(box(html, 'Antibody clone')).toBe('MIB-1');
    expect(html).toMatch(/<option value="ikwg-ki67:2021" selected="">IKWG 2021<\/option>/);
    expect(box(html, 'Cut-off 1 in percent')).toBe('5');
    expect(box(html, 'Cut-off 2 in percent')).toBe('30');
    expect(html).toContain('Its range is fixed: 0 to 100%.');
    expect([...html.matchAll(/<input type="radio"[^>]*>/g)].map((m) => m[0].includes('checked=""'))).toEqual([false, true]);
    expect(html).toMatch(/<option value="whole-slide" selected="">Whole slide<\/option>/);
    // No threshold box, and the plan in words below.
    expect(html).not.toContain('Threshold for Product A');
    expect(html).toContain('data-testid="plan-scoring"');
    expect(html).not.toContain('This version has no form');
  });

  it('HER2 (ordinal): levels, cut-off levels, the primary one and the kappa weights', () => {
    const html = render(fixture('pathology-her2-study').draft!.draft);
    expect(box(html, 'Levels, lowest first')).toBe('0, 1+, 2+, 3+');
    const checks = [...html.matchAll(/<input type="checkbox"([^>]*)\/?>.*?<\/span><span>([^<]*)<\/span><\/label>/g)].map((m) => [m[2], m[1]!.includes('checked=""')]);
    expect(checks.filter(([l]) => ['1+', '2+', '3+'].includes(l as string))).toEqual([
      ['1+', true],
      ['2+', false],
      ['3+', true],
    ]);
    expect(html).toMatch(/<option value="quadratic" selected="">Quadratic<\/option>/);
  });

  it('readers: three, compared by Lin’s CCC', () => {
    const html = render(fixture('pathology-ki67-readers-study').draft!.draft);
    expect(html).toMatch(/<option value="3" selected="">3 readers<\/option>/);
    expect(html).toMatch(/<option value="ccc" selected="">Lin’s CCC<\/option>/);
    expect(box(html, 'Reader 3: label')).toBe('Reader 3');
  });

  it('cell detection by class and slide QC on yes/no pathology plans', () => {
    const cells = render(fixture('pathology-ki67-cells-study').study!.versions[0]!.plan);
    expect(box(cells, 'Match within, in µm')).toBe('8');
    expect(box(cells, 'Slide µm per pixel, x')).toBe('4');
    expect(box(cells, 'Positive cell values')).toBe('Tumor: Positive, Positive');
    expect(box(cells, 'Excluded cell values (optional)')).toBe('Stroma, Immune cells');
    const qc = render(fixture('pathology-qc-study').draft!.draft);
    expect(box(qc, 'Flag classes')).toBe('blur, fold');
    expect(box(qc, 'QC product 1: name')).toBe('QC product Q');
    expect(box(qc, 'Tile edge in level-0 pixels')).toBe('256');
  });

  it('a radiology plan has no endpoint kind, cell or QC section; a draft can switch domain; pathology products are named here', () => {
    const rad = draftPlan({ title: '', domain: 'radiology', intendedUse: '', population: { description: '', sites: [] }, products: [{ id: 'A', name: 'Product A', version: '' }], productUnderTest: 'A' });
    const html = render(rad);
    expect(html).not.toContain('Scored, at cut-offs');
    expect(html).not.toContain('Cell detection');
    expect(html).not.toContain('Slide QC');
    expect(html).not.toContain('Evaluates');
    expect(render(rad, { canChangeDomain: true })).toMatch(/<option value="radiology" selected="">Radiology exams<\/option>/);
    expect(box(render(fixture('pathology-ki67-study').draft!.draft, { editProducts: true }), 'Product 1: name')).toBe('Product A');
  });
});
