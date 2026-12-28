/**
 * The results gate's selectors (#258 P2; strict review T2, decision 1
 * acceptance 4-5): what the Product evaluation page may show in each phase
 * of a study, which version is shown first, the red banners, the pre-lock
 * checklist, and how the study import's files become the plan's data
 * fingerprint (D1 keys outputs by product name, P1 by plan product id).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildDataFingerprint, dataSha256, type FileFingerprint } from '../src/lib/plan/fingerprint';
import {
  currentStudy,
  preLockChecklist,
  resultsView,
  resultsVisible,
  ResultsClosedError,
  studyPhase,
} from '../src/lib/plan/gate';
import { importFingerprint, planProductsFromImport } from '../src/lib/plan/from-import';
import { draftPlan, validatePlan, type AnalysisPlan } from '../src/lib/plan/plan';
import { amendStudy, createStudy, lockStudy, NotLockedError, openResults, tombstoneStudy, type StudyContext } from '../src/lib/plan/study';
import type { StudyFileHash } from '../src/lib/study/import';

const ctx: StudyContext = { actor: 'Dr A', now: '2026-12-01T10:00:00.000Z', appVersion: '0.22.0', statsVersion: 'tamias-stats-1' };
const REASON = 'The protocol threshold is 0.40, not 0.50.';
const ff = (role: FileFingerprint['role'], c: string, productId: string | null = null): FileFingerprint => ({
  role,
  productId,
  format: 'csv',
  size: 1,
  bytesSha256: c.repeat(64),
  contentSha256: c.repeat(64),
});
const DATA = buildDataFingerprint([ff('cases', 'a'), ff('reference', 'b'), ff('output', 'c', 'A')]);

function plan(threshold = 0.5): AnalysisPlan {
  return {
    ...draftPlan({
      title: 'Head CT bleed triage',
      domain: 'radiology',
      intendedUse: 'Flag non-contrast head CT with suspected haemorrhage.',
      population: { description: 'Adults, emergency department', sites: ['site-1'] },
      products: [{ id: 'A', name: 'Product A', version: '2.0' }],
      productUnderTest: 'A',
    }),
    thresholds: [{ productId: 'A', threshold, positiveWhen: 'score>=threshold' }],
  };
}

const at = (minute: number) => ({ ...ctx, now: `2026-12-01T10:${String(minute).padStart(2, '0')}:00.000Z` });

describe('study phase and the results gate', () => {
  it('shows no results for no study, a draft, or a locked study whose results were not opened', async () => {
    expect(resultsVisible(null)).toBe(false);
    const draft = await createStudy(plan(), ctx);
    expect(studyPhase(draft)).toBe('draft');
    expect(resultsVisible(draft)).toBe(false);
    expect(() => resultsView(draft)).toThrow(NotLockedError);

    const locked = await lockStudy(draft, DATA, at(1));
    expect(studyPhase(locked)).toBe('locked');
    expect(resultsVisible(locked)).toBe(false);
    expect(() => resultsView(locked)).toThrow(ResultsClosedError);

    const { study: open } = await openResults(locked, at(2));
    expect(studyPhase(open)).toBe('results-open');
    expect(resultsVisible(open)).toBe(true);
    const view = resultsView(open);
    expect(view.order.map((v) => v.version)).toEqual([1]);
    expect(view.banners).toEqual([]);
    expect(view.order[0]).toMatchObject({ primary: true, verdictAllowed: true, label: 'Version 1 of 1' });
  });

  it('after an amendment made after results were opened: v1 stays first and primary, v2 has the red banner and no verdict', async () => {
    const s0 = await lockStudy(await createStudy(plan(), ctx), DATA, at(1));
    const { study: s1 } = await openResults(s0, at(2));
    const s2 = await amendStudy(s1, { plan: plan(0.4), reason: REASON }, at(3));
    const view = resultsView(s2);
    expect(view.order.map((v) => v.version)).toEqual([1, 2]);
    expect(view.primaryVersion).toBe(1);
    expect(view.order[0]).toMatchObject({ primary: true, verdictAllowed: true, banner: null });
    expect(view.order[1]).toMatchObject({
      primary: false,
      verdictAllowed: false,
      label: 'Secondary analysis, plan amended after results were seen',
      banner: `Amendment 1, made after results were seen: ${REASON}`,
    });
    // The banner goes on every result page, so the view carries it at the top level.
    expect(view.banners).toEqual([`Amendment 1, made after results were seen: ${REASON}`]);
  });

  it('after an amendment made before results were opened: v2 is primary and shown first, with no banner', async () => {
    const s0 = await lockStudy(await createStudy(plan(), ctx), DATA, at(1));
    const s1 = await amendStudy(s0, { plan: plan(0.4), reason: REASON }, at(2));
    expect(studyPhase(s1)).toBe('locked');
    const { study: s2 } = await openResults(s1, at(3));
    const view = resultsView(s2);
    expect(view.order.map((v) => v.version)).toEqual([2, 1]);
    expect(view.order[0]).toMatchObject({ primary: true, label: 'Amended before results were seen (v2 of 2)' });
    expect(view.order[1]).toMatchObject({ primary: false, verdictAllowed: false });
    expect(view.banners).toEqual([]);
  });

  it('a study that was set aside is in its own phase', async () => {
    const s = await tombstoneStudy(await createStudy(plan(), ctx), 'Started with the wrong case list file.', at(1));
    expect(studyPhase(s)).toBe('set-aside');
  });

  it('the current study is the newest one that was neither set aside nor followed by another', async () => {
    const a = await createStudy(plan(), { ...ctx, id: 'study_a', now: '2026-12-01T09:00:00.000Z' });
    const b = await createStudy(plan(), { ...ctx, id: 'study_b', now: '2026-12-01T11:00:00.000Z' });
    const c = await createStudy(plan(), { ...ctx, id: 'study_c', now: '2026-12-01T10:00:00.000Z' });
    expect(currentStudy([])).toBeNull();
    expect(currentStudy([a, b, c])!.id).toBe('study_b');
    expect(currentStudy([a, { ...b, supersededBy: 'study_x' }, c])!.id).toBe('study_c');
    expect(currentStudy([a, { ...b, tombstone: { at: ctx.now!, reason: 'x'.repeat(20) } }])!.id).toBe('study_a');
  });
});

describe('the pre-lock checklist', () => {
  const empty = draftPlan({
    title: '',
    domain: 'radiology',
    intendedUse: '',
    population: { description: '', sites: [] },
    products: [{ id: 'A', name: 'Product A', version: '' }],
    productUnderTest: 'A',
  });

  it('names each missing plan field in words, and the data problems first', () => {
    const items = preLockChecklist({ plan: empty, dataBlocking: ['Case list: 2 rows have no exam id (rows 3, 4).'], hasData: true });
    expect(items).toEqual([
      'Case list: 2 rows have no exam id (rows 3, 4).',
      'Give the plan a title.',
      'Describe the intended use.',
      'Describe the population.',
      'List at least one site.',
      'Give the version of Product A.',
      'Set the threshold for Product A.',
    ]);
  });

  it('asks for the data when there is none, and is empty for a complete plan with clean data', () => {
    expect(preLockChecklist({ plan: plan(), dataBlocking: [], hasData: false })).toEqual(['Load the case list, the reference and each product’s outputs.']);
    expect(preLockChecklist({ plan: plan(), dataBlocking: [], hasData: true })).toEqual([]);
  });

  it('words a field the form shows by its label and its unit, not the schema’s path (UI test 2, finding 4)', () => {
    const at = (over: Partial<AnalysisPlan>) => preLockChecklist({ plan: { ...plan(), ...over }, dataBlocking: [], hasData: true });
    expect(at({ alpha: 0.9 })).toEqual(['Alpha (two-sided): enter a number above 0 and at most 0.5.']);
    expect(at({ alpha: 0 })).toEqual(['Alpha (two-sided): enter a number above 0 and at most 0.5.']);
    // A sensitivity target is typed in percent: 180 is stored as 1.8.
    const p = plan();
    expect(at({ endpoints: { ...p.endpoints, primary: { ...p.endpoints.primary, target: 1.8 } } })).toEqual(['Target in percent: enter a value from 0 to 100 %, or leave it empty for no verdict.']);
    expect(at({ endpoints: { ...p.endpoints, primary: { ...p.endpoints.primary, target: -0.1 } } })).toEqual(['Target in percent: enter a value from 0 to 100 %, or leave it empty for no verdict.']);
    expect(at({ bootstrap: { ...p.bootstrap, resamples: 0 } })).toEqual(['Bootstrap resamples: enter a whole number from 1 to 1000000.']);
    expect(at({ bootstrap: { ...p.bootstrap, seed: 1.5 } })).toEqual(['Bootstrap seed: enter a whole number from 0 to 4294967295.']);
    expect(at({ delongMinPerClass: 1 })).toEqual(['DeLong minimum per class: enter a whole number from 2 to 100000.']);
    // A new, empty prevalence row: one line per box, by its label, in percent.
    expect(at({ prevalences: [{ label: '', value: NaN, source: '' }] })).toEqual([
      'Prevalence 1: label: give the prevalence a short label.',
      'Prevalence 1 in percent: enter a value above 0 and below 100 %.',
      'Prevalence 1: source: name where the prevalence comes from.',
    ]);
    expect(at({ prevalences: [{ label: 'Screening', value: 1, source: 'Registry 2025' }] })).toEqual(['Prevalence 1 in percent: enter a value above 0 and below 100 %.']);
    // The cross-field checks come once every box holds a value of its kind.
    expect(at({ prevalences: [{ label: 'Screening', value: 0.1, source: 'Registry 2025' }, { label: 'Screening', value: 0.02, source: 'x'.repeat(301) }] })).toEqual([
      'Prevalence 2: source: 300 characters at most.',
      'Prevalences: the label "Screening" is used twice; give each prevalence its own label.',
    ]);
  });

  it('asks for the sites the subgroup or the site case mix compares to be in Sites (UI test 2, finding 19)', () => {
    const p = plan();
    const sg = { field: 'site', groupA: 'site-a', groupB: 'site-b', metric: 'sensitivity' as const, productId: 'A', margin: 0.1, verdictRule: 'newcombe-lower-above-minus-margin' as const, interval: 'newcombe-independent' as const, minN: 4 };
    const at = (sites: string[], over: Partial<AnalysisPlan>) => preLockChecklist({ plan: { ...p, population: { ...p.population, sites }, ...over }, dataBlocking: [], hasData: true });
    expect(at(['site-a'], { subgroup: sg })).toEqual(['Sites lists site-a, but the subgroup compares site-a with site-b. Add site-b to Sites, or compare sites that are in the list.']);
    expect(at(['site-a', 'site-b'], { subgroup: sg })).toEqual([]);
    // A subgroup by another column is not about sites.
    expect(at(['site-a'], { subgroup: { ...sg, field: 'sex', groupA: 'F', groupB: 'M' } })).toEqual([]);
    const cm = { siteField: 'centre', strata: ['careSetting'], standard: 'site' as const, standardSite: 'c3', metric: 'specificity' as const, productId: 'A', method: 'direct-standardisation' as const, interval: 'cluster-bootstrap' as const, comparison: { a: 'c1', b: 'c2' }, crossCheck: 'none' as const };
    expect(at(['c1'], { caseMix: cm })).toEqual(['Sites lists c1, but the site case mix compares c1 with c2 and standardises to c3. Add c2 and c3 to Sites, or compare sites that are in the list.']);
    expect(at(['c1', 'c2', 'c3'], { caseMix: cm })).toEqual([]);
  });

  it('passes through a plan problem the form has no box for, as the schema states it (as for JSON and import)', () => {
    const p = plan();
    const bad = { ...p, endpoints: { ...p.endpoints, secondary: [{ ...p.endpoints.primary, id: 'primary' }] } };
    expect(preLockChecklist({ plan: bad, dataBlocking: [], hasData: true })).toEqual(['endpoints: the id "primary" is used twice']);
    expect(validatePlan({ ...p, alpha: 0.9 })).toEqual(['alpha must be at most 0.5']);
  });
});

describe('import files to the data fingerprint', () => {
  const h = (role: StudyFileHash['role'], c: string, product?: string): StudyFileHash => ({
    role,
    ...(product ? { product } : {}),
    size: 10,
    bytesSha256: c.repeat(64),
    contentSha256: c.repeat(64),
  });
  const products = [
    { id: 'A', name: 'Product A', version: '2.4.1' },
    { id: 'B', name: 'Product B', version: '1.0' },
  ];

  it('maps each product name to its plan product id, and box files keep their own role', async () => {
    const fp = importFingerprint(
      [h('cases', 'a'), h('reference', 'b'), h('reference-boxes', 'e'), h('output', 'c', 'Product A'), h('output-boxes', 'f', 'Product A'), h('output', 'd', 'Product B')],
      products,
    );
    expect(fp.files.map((f) => [f.role, f.productId, f.format])).toEqual([
      ['cases', null, 'table-content-v1'],
      ['reference', null, 'table-content-v1'],
      ['reference-boxes', null, 'boxes-content-v1'],
      ['output', 'A', 'table-content-v1'],
      ['output', 'B', 'table-content-v1'],
      ['output-boxes', 'A', 'boxes-content-v1'],
    ]);
    expect(fp.files.every((f) => f.size === 10)).toBe(true);
    // The order the files come in does not change the hash.
    const again = importFingerprint([h('output', 'd', 'Product B'), h('output', 'c', 'Product A'), h('reference', 'b'), h('cases', 'a'), h('output-boxes', 'f', 'Product A'), h('reference-boxes', 'e')], products);
    expect(await dataSha256(again)).toBe(await dataSha256(fp));
  });

  it('refuses an output whose product is not in the plan, and a plan product with no outputs', () => {
    expect(() => importFingerprint([h('cases', 'a'), h('reference', 'b'), h('output', 'c', 'Product C')], products)).toThrow(
      'The outputs of Product C belong to no product in the plan.',
    );
    expect(() => importFingerprint([h('cases', 'a'), h('reference', 'b'), h('output', 'c', 'Product A')], products)).toThrow('Product B in the plan has no outputs file.');
  });

  it('keeps plan product ids by name and gives a new product the next free letter', () => {
    const next = planProductsFromImport(products, [
      { product: 'Product B', version: '' },
      { product: 'Product D', version: '3.1' },
    ]);
    expect(next).toEqual([
      { id: 'B', name: 'Product B', version: '1.0' },
      { id: 'A', name: 'Product D', version: '3.1' },
    ]);
    // A version in the import wins over one typed in the plan.
    expect(planProductsFromImport(products, [{ product: 'Product A', version: '2.5' }])).toEqual([{ id: 'A', name: 'Product A', version: '2.5' }]);
  });
});

describe('result components carry data-result', () => {
  // Strict review T2: every result component carries the attribute, so the
  // e2e check "no [data-result] before the lock" covers it. A new file in
  // results/ that forgets it fails here.
  const dir = 'src/components/evaluate/results';
  const files = readdirSync(dir).filter((f) => f.endsWith('.tsx'));
  it('there are result components', () => expect(files.length).toBeGreaterThan(0));
  for (const f of files) {
    it(f, () => {
      const src = readFileSync(join(dir, f), 'utf8');
      const components = [...src.matchAll(/^(?:export )?function ([A-Z]\w*)\(/gm)].map((m) => m[1]);
      const tagged = (src.match(/data-result=/g) ?? []).length;
      expect(components.length).toBeGreaterThan(0);
      expect(tagged, `${f}: one data-result per component`).toBeGreaterThanOrEqual(components.length);
    });
  }
});
