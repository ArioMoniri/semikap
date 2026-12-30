/**
 * The results page model on the two e2e fixtures (#258 S3), pinned so the e2e
 * tests can check the screen shows exactly the results engine's output:
 *
 * - radiology: D1's 24 pseudonymous CT exams (e2e/fixtures/study-import),
 *   with the plan the e2e test types in (thresholds 0.5, an 80% sensitivity
 *   target, the AUC, Product A paired with Product B, and the pre-specified
 *   subgroup site-b against site-a, #258 S4, and the site case-mix
 *   standardisation of specificity over care setting, site-a minus site-b,
 *   #258 S5, and PPV and NPV at two declared prevalences, 2% and 8%, #288 E10);
 * - pathology: D2's nine slides (tests/fixtures/pathology-eval), combined
 *   into patients by the highest slide score, with the same pair.
 *
 * The pinned files are e2e/fixtures/study-results/*.json. Regenerate with
 * UPDATE_E2E_FIXTURE=1; the counts below are worked out by hand from the
 * fixture files and must not move.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseSlideManifest } from '../src/lib/pathology/eval/slide-manifest';
import { parseSlideReference, parseSlideScores } from '../src/lib/pathology/eval/slide-scores';
import { joinSlideStudy } from '../src/lib/pathology/eval/slide-study';
import { importFingerprint, planProductsFromImport } from '../src/lib/plan/from-import';
import { draftPlan, type AnalysisPlan } from '../src/lib/plan/plan';
import { createStudy, lockStudy, openResults, type StudyContext } from '../src/lib/plan/study';
import { resultsView } from '../src/lib/plan/gate';
import { computeResults } from '../src/lib/results/engine';
import { pageVersion, type PageVersion } from '../src/lib/results/page';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';
import { joinStudy, parseCases, parseOutput, parseReference, studyDataFiles } from '../src/lib/study/import';
import pkg from '../package.json';

/** The salt the e2e tests give the profile, so the pseudonyms (and the patient bootstrap order) match. */
export const E2E_SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const ctx: StudyContext = { actor: 'e2e', now: '2026-12-27T10:00:00.000Z', appVersion: pkg.version, statsVersion: STATS_MODULE_VERSION };
const D1 = 'e2e/fixtures/study-import';
const D2 = 'tests/fixtures/pathology-eval';
const OUT = 'e2e/fixtures/study-results';

/** What the e2e test compares with the screen: every measure's four parts, and the verdict. */
function pinned(page: PageVersion) {
  const measures: Record<string, { label: string; value: string; interval: string; other: string | null; n: string }> = {};
  const predictive: { id: string; heading: string; studyNote: string; declaredHeading: string; declaredNote: string; sources: string[] }[] = [];
  for (const block of [...page.products, ...page.pairs, ...(page.subgroup ? [page.subgroup] : []), ...(page.caseMix ? [page.caseMix] : [])]) {
    for (const a of block.analyses) {
      const pv = 'predictive' in a ? a.predictive : undefined;
      for (const m of [...a.measures, ...(pv ? [...pv.study, ...pv.declared] : [])]) measures[m.id] = { label: m.label, ...m.shown, unit: undefined } as never;
      if (pv) predictive.push({ id: pv.id, heading: pv.heading, studyNote: pv.studyNote, declaredHeading: pv.declaredHeading, declaredNote: pv.declaredNote, sources: pv.sources });
    }
  }
  for (const k of Object.keys(measures)) delete (measures[k] as { unit?: string }).unit;
  return {
    verdict: page.verdict,
    subgroup: page.subgroup ? { heading: page.subgroup.heading, verdict: page.subgroup.verdict, rule: page.subgroup.rule } : null,
    caseMix: page.caseMix ? { heading: page.caseMix.heading, caution: page.caseMix.caution, plan: page.caseMix.plan, notes: page.caseMix.analyses.map((a) => a.notes) } : null,
    // PPV and NPV at the plan's declared prevalences (#288 E10); left out of a page that has none.
    ...(predictive.length > 0 ? { predictive } : {}),
    measures,
  };
}

function pin(name: string, value: unknown) {
  const json = `${JSON.stringify(value, null, 2)}\n`;
  if (process.env.UPDATE_E2E_FIXTURE === '1') writeFileSync(`${OUT}/${name}`, json);
  expect(readFileSync(`${OUT}/${name}`, 'utf8')).toBe(json);
}

/** The declared prevalences of the radiology plan (#288 E10). */
const RADIOLOGY_PREVALENCES = [
  { label: 'outpatient', value: 0.02, source: 'Department audit of 2025 head CT reports' },
  { label: 'emergency department', value: 0.08, source: 'Published emergency department cohort cited in the protocol' },
];

async function radiology() {
  const read = (f: string) => new Uint8Array(readFileSync(`${D1}/${f}`));
  const cases = await parseCases('cases.csv', read('cases.csv'), E2E_SALT);
  const reference = await parseReference('reference.tsv', read('reference.tsv'), E2E_SALT);
  const a = await parseOutput('product-a.csv', read('product-a.csv'), E2E_SALT, { name: 'Product A', version: '' });
  const b = await parseOutput('product-b.xlsx', read('product-b.xlsx'), E2E_SALT, { name: 'Product B', version: '' });
  const input = { cases, reference, products: [{ output: a }, { output: b }] };
  const joined = joinStudy(input);
  const products = planProductsFromImport([], joined.report.products).map((p) => ({ ...p, version: p.version || '1.0' }));
  const base = draftPlan({
    title: 'Head CT triage, local check',
    domain: 'radiology',
    intendedUse: 'Flag non-contrast head CT with suspected haemorrhage for priority reading.',
    population: { description: 'Adults seen in the emergency department', sites: ['site-a', 'site-b'] },
    products,
    productUnderTest: 'A',
  });
  const plan: AnalysisPlan = {
    ...base,
    endpoints: {
      primary: { ...base.endpoints.primary, target: 0.8 },
      secondary: [...base.endpoints.secondary, { id: 'auc', metric: 'auc', productId: 'A', target: null }],
    },
    thresholds: [
      { productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' },
      { productId: 'B', threshold: 0.5, positiveWhen: 'score>=threshold' },
    ],
    vendorPairs: [{ a: 'A', b: 'B', tests: ['mcnemar-exact', 'delong-paired'] }],
    subgroup: {
      field: 'site',
      groupA: 'site-a',
      groupB: 'site-b',
      metric: 'sensitivity',
      productId: 'A',
      margin: 0.1,
      verdictRule: 'newcombe-lower-above-minus-margin',
      interval: 'newcombe-independent',
      minN: 4,
    },
    caseMix: {
      siteField: 'site',
      strata: ['careSetting'],
      standard: 'pooled',
      standardSite: null,
      metric: 'specificity',
      productId: 'A',
      method: 'direct-standardisation',
      interval: 'cluster-bootstrap',
      comparison: { a: 'site-a', b: 'site-b' },
      crossCheck: 'mantel-haenszel',
    },
    // PPV and NPV at two declared prevalences (#288 E10), as the e2e test types them in.
    prevalences: RADIOLOGY_PREVALENCES,
  };
  const study = await lockStudy(await createStudy(plan, ctx), importFingerprint(studyDataFiles(input), plan.products), ctx);
  const opened = await openResults(study, ctx);
  const results = computeResults(opened.analysis, joined.units);
  const view = resultsView(opened.study);
  return { results, page: pageVersion(results, opened.study.versions[0]!.plan, view.order[0]!, 1) };
}

describe('radiology: D1’s 24 exams', () => {
  it('hand counts: Product A at 0.5 finds 7 of 8 positives; its two exams with no output (one positive, one negative) count against it under intention-to-diagnose', async () => {
    const { results } = await radiology();
    expect(results.units).toMatchObject({ total: 24, noReference: 1, withReference: 23, positive: 8, negative: 15 });
    const [itd, excl] = results.products[0]!.analyses;
    expect(itd!.role).toBe('primary');
    expect(itd!.failureRule).toBe('intention-to-diagnose');
    expect(itd!.table).toMatchObject({ tp: 7, fn: 1, fp: 1, tn: 14, failedNegative: 1, failedPositive: 1 });
    expect(excl!.role).toBe('sensitivity-analysis');
    expect(excl!.table).toMatchObject({ tp: 7, fn: 0, fp: 0, tn: 14 });
  });

  it('hand counts of the subgroup: site-a finds 4 of 4 positives; site-b 3 of 4, its fourth positive (EX-01105) has no output; 6 patients have exams at both sites', async () => {
    const { results } = await radiology();
    const [itd, excl] = results.subgroup!.analyses;
    expect(itd).toMatchObject({ role: 'primary', units: 23, otherUnits: 0, clustersInBothGroups: 6 });
    expect(itd!.groupA).toMatchObject({ value: 'site-a', numerator: 4, denominator: 4, units: 12 });
    expect(itd!.groupB).toMatchObject({ value: 'site-b', numerator: 3, denominator: 4, units: 11 });
    expect(itd!.difference.estimate).toBe(-0.25);
    expect(itd!.difference.stratifiedByGroup).toBe(false);
    expect(excl!.groupB).toMatchObject({ numerator: 3, denominator: 3 });
  });

  it('hand counts of the case mix: specificity by care setting; site-a 8 of 8 negatives (4 inpatient, 4 outpatient), site-b 6 of 7 (its inpatient EX-01049 has no output; no scored negative reaches 0.5)', async () => {
    const { results } = await radiology();
    const [itd, excl] = results.caseMix!.analyses;
    expect(itd).toMatchObject({ role: 'primary', units: 15, leftOut: 0, standardTotal: 15 });
    expect(itd!.strata.map((s) => [s.label, s.standardCount])).toEqual([
      ['careSetting = inpatient', 8],
      ['careSetting = outpatient', 7],
    ]);
    const [a, b] = itd!.sites;
    expect(a!.cells.map((c) => [c.numerator, c.denominator])).toEqual([
      [4, 4],
      [4, 4],
    ]);
    expect(b!.cells.map((c) => [c.numerator, c.denominator])).toEqual([
      [3, 4],
      [3, 3],
    ]);
    // Six patients have exams at both sites, so the difference resamples patients across both sites.
    expect(itd!.difference!.bootstrapStrata).toBe('none');
    expect(excl!.sites[1]!.cells.map((c) => [c.numerator, c.denominator])).toEqual([
      [3, 3],
      [3, 3],
    ]);
  });

  it('each product’s 2 × 2 table is on the page, reference down and the product’s call across (UI test 2, finding 16)', async () => {
    const { page, results } = await radiology();
    for (const [i, p] of results.products.entries())
      for (const [j, a] of p.analyses.entries()) {
        const t = a.table!;
        expect(page.products[i]!.analyses[j]!.table).toEqual({
          caption: 'Exams by reference and product call: reference down, product across',
          rows: ['Positive', 'Negative'],
          cols: ['Positive', 'Negative'],
          counts: [
            [t.tp, t.fn],
            [t.fp, t.tn],
          ],
        });
      }
    // Product A, intention-to-diagnose: 7 found, 1 missed (EX-01105), 1 false alarm (EX-01049).
    expect(page.products[0]!.analyses[0]!.table!.counts[0]).toEqual([7, 1]);
    expect(page.products[0]!.analyses[0]!.table!.counts[1]![0]).toBe(1);
  });

  it('the page model: verdict, scope, and every measure with its interval, n and unit', async () => {
    const { page } = await radiology();
    expect(page.verdict.kind).toBe('inconclusive');
    expect(page.scope).toContain('Adults seen in the emergency department, at site-a, site-b. 24 exams; 23 with a usable reference, from 17 patients');
    expect(page.scope).toMatch(/lock hash [0-9a-f]{16}\.$/);
    expect(page.products[0]!.analyses[1]!.title).toBe('Sensitivity analysis: exams with no output left out');
    const pair = page.pairs[0]!.analyses[0]!.measures.find((m) => m.id === 'A-B:intention-to-diagnose:delta-auc')!;
    expect(pair.shown.other).toMatch(/^Paired DeLong not tested: DeLong needs at least 10 reference-positive and 10 reference-negative exams; this has 8 and 15\.$/);
    for (const block of [...page.products, ...page.pairs, page.subgroup!])
      for (const a of block.analyses)
        for (const m of a.measures) {
          for (const part of ['value', 'interval', 'n', 'unit'] as const) expect(m.shown[part], `${m.id} ${part}`).not.toBe('');
          expect(m.shown.unit).toBe('exam');
        }
    pin('radiology.json', pinned(page));
  });
});

describe('pathology: D2’s slides combined into patients', () => {
  /** The locked study the pathology e2e test stores, and the page it must show. */
  it('is pinned with the e2e salt', async () => {
    const pick = (f: string) => ({ name: f, bytes: new Uint8Array(readFileSync(`${D2}/${f}`)) });
    const base = draftPlan({
      title: 'Colon biopsy triage, made-up cohort',
      domain: 'pathology',
      intendedUse: 'Flag H&E colon slides with suspected adenocarcinoma for priority review.',
      population: { description: 'Made-up slides', sites: ['site-1', 'site-2'] },
      products: [
        { id: 'A', name: 'Product A', version: '1.0' },
        { id: 'B', name: 'Product B', version: '2.0' },
      ],
      productUnderTest: 'A',
    });
    const plan: AnalysisPlan = {
      ...base,
      thresholds: [
        { productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' },
        { productId: 'B', threshold: 0.5, positiveWhen: 'score>=threshold' },
      ],
      vendorPairs: [{ a: 'A', b: 'B', tests: ['mcnemar-exact', 'delong-paired'] }],
      aggregation: { to: 'patient', rule: 'max' },
    };
    const s = joinSlideStudy(
      {
        manifest: await parseSlideManifest(pick('slides.csv'), E2E_SALT, plan.slideIds!),
        reference: await parseSlideReference(pick('reference.csv'), E2E_SALT),
        outputs: [await parseSlideScores(pick('product-a.csv'), E2E_SALT, 'A'), await parseSlideScores(pick('product-b.tsv'), E2E_SALT, 'B')],
      },
      plan,
    );
    const locked = await lockStudy(await createStudy(plan, { ...ctx, id: 'study_e2e_pathology_s3' }), s.fingerprint!, ctx);
    const opened = await openResults(locked, ctx);
    const results = computeResults(opened.analysis, s.units, { slides: s.slides });
    expect(results.unitLevel).toBe('patient');
    expect(results.products[0]!.analyses[0]!.table).toMatchObject({ tp: 2, fn: 0, fp: 0, tn: 3 });
    const page = pageVersion(results, plan, resultsView(opened.study).order[0]!, 1);
    expect(page.scope).toContain('9 slides combined into 6 patients by the highest slide score; 5 with a usable reference');
    expect(page.verdict.kind).toBe('no-target');
    pin('pathology-study.json', { salt: E2E_SALT, study: locked });
    pin('pathology.json', pinned(page));
  });
});
