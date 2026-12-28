/**
 * Site case-mix standardisation in the results engine and on the results page
 * (#258 slice S5; evaluation review §2.4; strict review T10; medical review §4
 * and P6; decision 1).
 *
 * Fixture: tests/fixtures/casemix/units.json, the Simpson's-paradox example of
 * the evaluation review §2.4 as made-up exams (no images), written with its
 * references (tests/fixtures/casemix/refs.json) by
 * `python3 scripts/stats_refs_s5.py`:
 *   site-a: small 20/40, large 45/50 (crude 72.2%)
 *   site-b: small  9/20, large 72/80 (crude 81.0%: site-b looks better)
 * standardised to the pooled mix (small 60, large 130): site-a 77.4%,
 * site-b 75.8% (site-a is slightly better). Two of site-b's small misses have
 * no output, and one found exam at site-a has no lesion size.
 *
 * References, all computed outside the TypeScript code:
 * - Wilson per site: statsmodels `proportion_confint(method='wilson')`;
 * - the standardised values, their Wald intervals and the difference: the
 *   formulas of §2.4 in Python, and the §2.4 hand values (tests/stats-standardise.test.ts);
 * - the Mantel-Haenszel risk difference with the Sato variance: Python, and
 *   R 4.3.3 with epiR (scripts/stats_refs_s5.R, tests/stats-standardise.test.ts);
 * - the patient bootstrap (patients resampled within site × lesion size, the
 *   standard weights held fixed): an independent Python port of
 *   cluster-bootstrap.ts, which must agree to the last digit.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildDataFingerprint, type DataFingerprint, type FileFingerprint } from '../src/lib/plan/fingerprint';
import { resultsView } from '../src/lib/plan/gate';
import { draftPlan, validatePlan, type AnalysisPlan, type CaseMixPlan } from '../src/lib/plan/plan';
import { amendStudy, createStudy, lockStudy, openResults, type Study, type StudyContext } from '../src/lib/plan/study';
import { computeResults, type CaseMixAnalysis, type StudyResults } from '../src/lib/results/engine';
import { caseMixPlanText } from '../src/lib/results/format-casemix';
import { pageVersion } from '../src/lib/results/page';
import { mulberry32 } from '../src/lib/stats/paired-tests';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';
import type { EvalUnit } from '../src/lib/study/eval-unit';

const FIX = join(__dirname, 'fixtures', 'casemix');
const UNITS = JSON.parse(readFileSync(join(FIX, 'units.json'), 'utf8')) as EvalUnit[];
type Boot = { low: number; high: number; valid: number; degenerate: number; clusters: number; strata: number };
type SiteRef = {
  cells: Record<string, [number, number]>;
  crude: { x: number; n: number; low: number; high: number };
  standardised: { estimate: number; se: number; low: number; high: number };
  boot: Boot;
};
type Ref = {
  units: number;
  'left out': number;
  strata: string[];
  'reference counts': Record<string, number>;
  weights: Record<string, number>;
  sites: Record<string, SiteRef>;
  difference: { a: string; b: string; estimate: number; se: number; low: number; high: number; boot: Boot };
  mantelHaenszel: { estimate: number; variance: number; low: number; high: number; used: string[] };
};
const REFS = JSON.parse(readFileSync(join(FIX, 'refs.json'), 'utf8')) as {
  alpha: number;
  resamples: number;
  seed: number;
  standards: Record<'pooled' | 'site-b', Record<'intention-to-diagnose' | 'exclude', Ref>>;
};

const h = (c: string) => c.repeat(64);
const ctx: StudyContext = { actor: 'Dr A', now: '2026-12-28T10:00:00.000Z', appVersion: '0.22.0', statsVersion: STATS_MODULE_VERSION };
const file = (role: FileFingerprint['role'], c: string, productId: string | null = null): FileFingerprint => ({
  role,
  productId,
  format: 'csv',
  size: 100,
  bytesSha256: h(c),
  contentSha256: h(c),
});
const DATA: DataFingerprint = buildDataFingerprint([file('cases', 'a'), file('reference', 'b'), file('output', 'c', 'A')]);

export const CASE_MIX: CaseMixPlan = {
  siteField: 'site',
  strata: ['lesion_size'],
  standard: 'pooled',
  standardSite: null,
  metric: 'sensitivity',
  productId: 'A',
  method: 'direct-standardisation',
  interval: 'cluster-bootstrap',
  comparison: { a: 'site-a', b: 'site-b' },
  crossCheck: 'mantel-haenszel',
};

function plan(caseMix: CaseMixPlan | null = CASE_MIX): AnalysisPlan {
  const p = draftPlan({
    title: 'Lung nodule CT, two sites',
    domain: 'radiology',
    intendedUse: 'Flag chest CT with a suspected lung nodule for priority reading.',
    population: { description: 'Adults, consecutive exams', sites: ['site-a', 'site-b'] },
    products: [{ id: 'A', name: 'Product A', version: '3.1' }],
    productUnderTest: 'A',
  });
  return {
    ...p,
    thresholds: [{ productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' }],
    caseMix,
    bootstrap: { resamples: REFS.resamples, seed: REFS.seed, cluster: 'patient' },
    alpha: REFS.alpha,
  };
}

async function opened(p: AnalysisPlan = plan()): Promise<Study> {
  const s = await lockStudy(await createStudy(p, { ...ctx, id: 'study_s5' }), DATA, ctx);
  return (await openResults(s, ctx)).study;
}
async function results(p: AnalysisPlan = plan(), units: readonly EvalUnit[] = UNITS): Promise<StudyResults> {
  const s = await lockStudy(await createStudy(p, { ...ctx, id: 'study_s5' }), DATA, ctx);
  return computeResults((await openResults(s, ctx)).analysis, units);
}
const close = (a: number | null | undefined, b: number, tol: number) => {
  expect(a).not.toBeNull();
  expect(a).toBeDefined();
  expect(Math.abs(a! - b), `${a} vs ${b}`).toBeLessThanOrEqual(tol);
};
const label = (v: string) => `lesion_size = ${v}`;
const primary = (r: StudyResults): CaseMixAnalysis => r.caseMix!.analyses[0]!;

describe('the Simpson fixture of the evaluation review §2.4: crude and standardised answers differ', () => {
  it('crude, site-b is better; standardised to the pooled mix, site-a is (slightly) better', async () => {
    const a = primary(await results());
    const [sa, sb] = a.sites;
    expect(sa!.site).toBe('site-a');
    expect(sb!.site).toBe('site-b');
    close(sa!.crude.estimate, 0.722222, 5e-7);
    close(sb!.crude.estimate, 0.81, 1e-15);
    expect(sb!.crude.estimate!).toBeGreaterThan(sa!.crude.estimate!);
    close(sa!.standardised!.estimate, 0.773684, 5e-7);
    close(sb!.standardised!.estimate, 0.757895, 5e-7);
    expect(sa!.standardised!.estimate!).toBeGreaterThan(sb!.standardised!.estimate!);
    close(a.difference!.estimate, 0.015789, 5e-7);
    close(a.difference!.wald.se, 0.056804, 5e-7);
    close(a.mantelHaenszel!.estimate, 0.015116, 5e-7);
    close(a.mantelHaenszel!.variance, 0.003112, 5e-7);
  });

  for (const standard of ['pooled', 'site-b'] as const) {
    for (const rule of ['intention-to-diagnose', 'exclude'] as const) {
      it(`against the references: standard ${standard}, ${rule}`, async () => {
        const ref = REFS.standards[standard][rule];
        const cm: CaseMixPlan = standard === 'pooled' ? CASE_MIX : { ...CASE_MIX, standard: 'site', standardSite: 'site-b' };
        const r = await results(plan(cm));
        const a = r.caseMix!.analyses.find((x) => x.failureRule === rule)!;
        expect(a.role).toBe(rule === 'intention-to-diagnose' ? 'primary' : 'sensitivity-analysis');
        expect(a.units).toBe(ref.units);
        expect(a.leftOut).toBe(ref['left out']);
        expect(a.strata.map((s) => s.values)).toEqual(ref.strata.map((v) => [v]));
        expect(a.strata.map((s) => s.label)).toEqual(ref.strata.map(label));
        for (const s of a.strata) {
          expect(s.standardCount).toBe(ref['reference counts'][s.values[0]!]);
          expect(s.weight).toBe(ref.weights[s.values[0]!]);
        }
        expect(a.sites.map((s) => s.site)).toEqual(Object.keys(ref.sites));
        for (const s of a.sites) {
          const sr = ref.sites[s.site]!;
          expect(s.cells.map((c) => [c.numerator, c.denominator])).toEqual(ref.strata.map((k) => sr.cells[k]));
          expect(s.crude).toMatchObject({ numerator: sr.crude.x, denominator: sr.crude.n });
          close(s.crude.wilson.low, sr.crude.low, 1e-9);
          close(s.crude.wilson.high, sr.crude.high, 1e-9);
          const st = s.standardised!;
          close(st.estimate, sr.standardised.estimate, 1e-15);
          close(st.wald.se, sr.standardised.se, 1e-15);
          close(st.wald.low, sr.standardised.low, 1e-9);
          close(st.wald.high, sr.standardised.high, 1e-9);
          expect(st.emptyStrata).toEqual([]);
          expect(st.bootstrapStrata).toBe('site-and-stratum');
          // The bootstrap port must agree to the last digit.
          expect(st.bootstrap!.low).toBe(sr.boot.low);
          expect(st.bootstrap!.high).toBe(sr.boot.high);
          expect(st.bootstrap).toMatchObject({ validDraws: sr.boot.valid, degenerateDraws: sr.boot.degenerate, clusters: sr.boot.clusters, B: REFS.resamples, seed: REFS.seed, resampled: 'patient' });
        }
        const d = a.difference!;
        expect([d.a, d.b]).toEqual([ref.difference.a, ref.difference.b]);
        close(d.estimate, ref.difference.estimate, 1e-15);
        close(d.wald.se, ref.difference.se, 1e-15);
        close(d.wald.low, ref.difference.low, 1e-9);
        close(d.wald.high, ref.difference.high, 1e-9);
        expect(d.bootstrap!.low).toBe(ref.difference.boot.low);
        expect(d.bootstrap!.high).toBe(ref.difference.boot.high);
        expect(d.bootstrap).toMatchObject({ validDraws: ref.difference.boot.valid, degenerateDraws: ref.difference.boot.degenerate, clusters: ref.difference.boot.clusters });
        expect(d.bootstrapStrata).toBe('site-and-stratum');
        const m = a.mantelHaenszel!;
        close(m.estimate, ref.mantelHaenszel.estimate, 1e-15);
        close(m.variance, ref.mantelHaenszel.variance, 1e-15);
        close(m.low, ref.mantelHaenszel.low, 1e-9);
        close(m.high, ref.mantelHaenszel.high, 1e-9);
        expect(m.strataUsed).toEqual(ref.mantelHaenszel.used.map(label));
        expect(m.oneSidedStrata).toEqual([]);
      });
    }
  }
});

describe('strict review T10 acceptance', () => {
  it('one stratum only: adjusted = crude', async () => {
    const units = UNITS.map((u) => ({ ...u, strata: { ...u.strata, mode: 'CT' } }));
    const a = primary(await results(plan({ ...CASE_MIX, strata: ['mode'] }), units));
    for (const s of a.sites) expect(s.standardised!.estimate).toBe(s.crude.estimate);
    expect(a.difference!.estimate).toBe(a.sites[0]!.crude.estimate! - a.sites[1]!.crude.estimate!);
  });

  it('an empty stratum in a site is named in the results and on the page, not silently dropped', async () => {
    // site-c has small lesions only: its standardised value needs a large-lesion rate it does not have.
    const extra: EvalUnit[] = Array.from({ length: 6 }, (_, i) => ({
      unitId: `site-c-small-p${i}`,
      clusterId: `site-c-pt${i}`,
      level: 'exam',
      strata: { site: 'site-c', lesion_size: 'small' },
      reference: { positive: true },
      scores: { 'Product A': i < 4 ? 0.8 : 0.2 },
    }));
    const study = await opened();
    const r = computeResults((await openResults(study, ctx)).analysis, [...UNITS, ...extra]);
    const a = primary(r);
    const c = a.sites.find((s) => s.site === 'site-c')!;
    expect(c.crude).toMatchObject({ numerator: 4, denominator: 6 });
    expect(c.standardised!.estimate).toBeNull();
    expect(c.standardised!.emptyStrata).toEqual([label('large')]);
    expect(c.standardised!.bootstrap).toBeNull();
    expect(c.standardised!.reason).toBe('Not estimable: no reference-positive exams in lesion_size = large, which has weight 66.3% in the standard.');
    // The pooled standard now counts site-c's exams too.
    expect(a.strata.find((s) => s.values[0] === 'small')!.standardCount).toBe(66);
    const page = pageVersion(r, study.versions[0]!.plan, resultsView(study).order[0]!, 1).caseMix!;
    const notes = page.analyses[0]!.notes.join('\n');
    expect(notes).toContain('site = site-c: not estimable, no reference-positive exams in lesion_size = large (weight 66.3%).');
    const std = page.analyses[0]!.measures.find((m) => m.id === 'casemix:intention-to-diagnose:site-c:standardised')!;
    expect(std.shown.value).toBe('Not estimable');
    expect(std.shown.interval).toBe('Not estimable: no reference-positive exams in lesion_size = large, which has weight 66.3% in the standard.');
    const row = page.analyses[0]!.measures.find((m) => m.id === 'casemix:intention-to-diagnose:site-c:stratum:large')!;
    expect(row.shown.value).toBe('Not estimable');
    expect(row.shown.n).toBe('0 reference-positive exams in site = site-c, lesion_size = large; standard weight 66.3%');
  });

  it('a stratum only one compared site has is named as one-sided in the Mantel-Haenszel cross-check', async () => {
    const extra: EvalUnit[] = [0, 1].map((i) => ({
      unitId: `site-a-medium-p${i}`,
      clusterId: `site-a-medium-pt${i}`,
      level: 'exam',
      strata: { site: 'site-a', lesion_size: 'medium' },
      reference: { positive: true },
      scores: { 'Product A': 0.8 },
    }));
    const a = primary(await results(plan(), [...UNITS, ...extra]));
    expect(a.mantelHaenszel!.oneSidedStrata).toEqual([label('medium')]);
    expect(a.mantelHaenszel!.strataUsed).toEqual([label('large'), label('small')]);
    close(a.mantelHaenszel!.estimate, REFS.standards.pooled['intention-to-diagnose'].mantelHaenszel.estimate, 1e-15);
    expect(a.sites[1]!.standardised!.emptyStrata).toEqual([label('medium')]);
    expect(a.difference!.estimate).toBeNull();
    expect(a.difference!.reason).toBe('Not estimable: site = site-b has no reference-positive exams in lesion_size = medium.');
  });
});

describe('what the engine leaves out, refuses or does not compute', () => {
  it('no case mix in the plan: no `caseMix` in the results and none on the page', async () => {
    const study = await opened(plan(null));
    const r = computeResults((await openResults(study, ctx)).analysis, UNITS);
    expect('caseMix' in r).toBe(false);
    expect(pageVersion(r, study.versions[0]!.plan, resultsView(study).order[0]!, 1).caseMix).toBeNull();
  });

  it('no comparison declared: no difference and no cross-check; no cross-check declared: none', async () => {
    const a = primary(await results(plan({ ...CASE_MIX, comparison: null, crossCheck: 'none' })));
    expect(a.difference).toBeNull();
    expect(a.mantelHaenszel).toBeNull();
    const b = primary(await results(plan({ ...CASE_MIX, crossCheck: 'none' })));
    expect(b.difference).not.toBeNull();
    expect(b.mantelHaenszel).toBeNull();
  });

  it('exams without the site or a stratum value are counted and left out', async () => {
    const a = primary(await results());
    expect(a.leftOut).toBe(1);
    expect(a.sites.reduce((s, x) => s + x.crude.denominator, 0) + a.leftOut).toBe(a.units);
  });

  it('one site: only its crude value, with the reason', async () => {
    const a = primary(await results(plan({ ...CASE_MIX, comparison: null, crossCheck: 'none' }), UNITS.filter((u) => u.strata.site === 'site-a')));
    expect(a.sites).toHaveLength(1);
    expect(a.sites[0]!.standardised).toBeNull();
    expect(a.reason).toBe('One site: standardisation compares sites, so only the crude value is given.');
  });

  it('a named standard site with no units: nothing to standardise to', async () => {
    const a = primary(await results(plan({ ...CASE_MIX, standard: 'site', standardSite: 'site-z' })));
    expect(a.standardTotal).toBe(0);
    expect(a.sites.every((s) => s.standardised === null)).toBe(true);
    expect(a.reason).toBe('Not estimable: the standard case mix (site = site-z) has no reference-positive exams.');
    expect(a.difference!.estimate).toBeNull();
  });

  it('specificity counts reference-negative exams', async () => {
    const r = await results(plan({ ...CASE_MIX, metric: 'specificity' }));
    expect(r.caseMix!.denominatorLabel).toBe('reference-negative exams');
    const a = primary(r);
    expect(a.sites.map((s) => [s.crude.numerator, s.crude.denominator])).toEqual([
      [17, 20],
      [16, 20],
    ]);
  });

  it('patients in two strata: resampled within each site; patients at two sites: across sites', async () => {
    const twoStrata = UNITS.map((u) => (u.unitId === 'site-a-small-p000' ? { ...u, clusterId: 'site-a-large-pt000' } : u));
    const a = primary(await results(plan(), twoStrata));
    expect(a.sites[0]!.standardised!.bootstrapStrata).toBe('site');
    expect(a.sites[1]!.standardised!.bootstrapStrata).toBe('site-and-stratum');
    expect(a.difference!.bootstrapStrata).toBe('site');
    const twoSites = UNITS.map((u) => (u.unitId === 'site-b-small-p000' ? { ...u, clusterId: 'site-a-small-pt000' } : u));
    expect(primary(await results(plan(), twoSites)).difference!.bootstrapStrata).toBe('none');
  });

  it('shuffled rows give identical case-mix results', async () => {
    const a = await results();
    const rng = mulberry32(11);
    const rows = [...UNITS];
    for (let i = rows.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [rows[i], rows[j]] = [rows[j]!, rows[i]!];
    }
    expect((await results(plan(), rows)).caseMix).toStrictEqual(a.caseMix);
  });

  it('a cross of two stratum fields', async () => {
    const units = UNITS.map((u) => ({ ...u, strata: { ...u.strata, sex: Number(u.unitId.slice(-1)) % 2 === 0 ? 'F' : 'M' } }));
    const a = primary(await results(plan({ ...CASE_MIX, strata: ['lesion_size', 'sex'] }), units));
    expect(a.strata.map((s) => s.label)).toEqual(['lesion_size = large, sex = F', 'lesion_size = large, sex = M', 'lesion_size = small, sex = F', 'lesion_size = small, sex = M']);
    expect(a.strata.reduce((s, x) => s + x.weight, 0)).toBeCloseTo(1, 15);
  });
});

describe('the plan declares the standardisation in advance', () => {
  it('validation names the plan fields', () => {
    const v = (cm: Partial<CaseMixPlan>) => validatePlan({ ...plan(), caseMix: { ...CASE_MIX, ...cm } });
    expect(v({})).toEqual([]);
    expect(v({ standard: 'site', standardSite: null })).toContain('caseMix.standardSite names the standard site when caseMix.standard is site, and is null otherwise');
    expect(v({ standardSite: 'site-a' })).toContain('caseMix.standardSite names the standard site when caseMix.standard is site, and is null otherwise');
    expect(v({ strata: ['site'] })).toContain('caseMix.strata must not include the site field');
    expect(v({ strata: ['a', 'b', 'c'] })).toContain('caseMix.strata allows at most 2 items');
    expect(v({ comparison: { a: 'site-a', b: 'site-a' } })).toContain('caseMix.comparison compares a site with itself');
    expect(v({ comparison: null })).toContain('caseMix.crossCheck: the Mantel-Haenszel cross-check needs a comparison of two sites');
    expect(v({ productId: 'Z' })).toContain('caseMix.productId is not in products');
    expect(validatePlan({ ...plan(), thresholds: [] })).toContain('thresholds: product "A" needs a threshold');
  });

  it('a scored plan (#288 E1) is refused a case mix: S5 standardises yes/no measures at a threshold', () => {
    const scored: AnalysisPlan = {
      ...draftPlan({
        title: 'Ki-67 in breast biopsies, local check',
        domain: 'pathology',
        intendedUse: 'Score Ki-67 in invasive breast carcinoma biopsies as the percent of positive tumour cells.',
        population: { description: 'Made-up biopsies', sites: ['site-a', 'site-b'] },
        products: [{ id: 'A', name: 'Product A', version: '1.0' }],
        productUnderTest: 'A',
      }),
      scoring: {
        marker: 'ki67',
        antibody: { clone: 'MIB-1' },
        platform: 'Automated stainer, laboratory protocol 4',
        tissue: 'Breast, invasive carcinoma, core biopsy',
        method: 'global',
        guideline: { id: 'ikwg-ki67', year: 2021 },
        scale: { kind: 'continuous', measure: 'percent-positive-cells', min: 0, max: 100, cutoffs: [{ value: 5, equalGoes: 'lower' }, { value: 30, equalGoes: 'upper' }], differences: { kind: 'absolute', logOffset: null } },
        primaryCutoff: 1,
        region: { source: 'whole-slide', label: null, annotationSha256: null },
      },
    };
    expect(validatePlan(scored)).toEqual([]);
    const problems = validatePlan({ ...scored, caseMix: CASE_MIX });
    expect(problems).toContain('caseMix: the site case-mix standardisation is for yes/no endpoints at a threshold; set it to null for a scored endpoint');
    // It is not also asked for a threshold the scored plan cannot have.
    expect(problems).not.toContain('thresholds: product "A" needs a threshold');
  });

  it('the plan in words, before the lock (no numbers from the data)', () => {
    expect(caseMixPlanText(CASE_MIX, { product: 'Product A', alpha: 0.05, unit: 'exam', resampled: 'patient' })).toEqual([
      'Sensitivity of Product A at each value of site, standardised directly over lesion_size to the pooled case mix of all sites (counted in reference-positive exams), with its crude value beside it.',
      'Primary interval: two-sided 95 percent patient bootstrap, patients resampled within site and stratum (within site, or across sites, when one patient is in more than one; the result says which), the standard weights held fixed. The Wald (delta-method) interval is shown as secondary.',
      'Compared: site = site-a minus site = site-b, with the Mantel-Haenszel risk difference (Sato variance) as a cross-check; its weights come from the data, so it is not the pre-specified analysis.',
      'A stratum a site has none of is named, and that site’s standardised value is not estimable. Nothing is imputed or dropped.',
    ]);
    expect(caseMixPlanText({ ...CASE_MIX, standard: 'site', standardSite: 'site-b', comparison: null, crossCheck: 'none' }, { product: 'Product A', alpha: 0.05, unit: 'exam', resampled: 'patient' })[0]).toBe(
      'Sensitivity of Product A at each value of site, standardised directly over lesion_size to the case mix of site = site-b (counted in reference-positive exams), with its crude value beside it.',
    );
  });

  it('changing the case mix after results were seen is an amendment, and both versions keep their numbers', async () => {
    const v1 = await opened();
    const amended = await amendStudy(v1, { plan: { ...v1.versions[0]!.plan, caseMix: { ...CASE_MIX, standard: 'site', standardSite: 'site-b' } }, reason: 'The protocol names site-b as the standard case mix.' }, ctx);
    expect(amended.versions[1]!.classification).toBe('amendment');
    expect(amended.versions[1]!.changedFields).toContain('caseMix');
    const view = resultsView(amended);
    const pages = [];
    for (const status of view.order) {
      const o = await openResults(amended, { ...ctx, version: status.version });
      pages.push(pageVersion(computeResults(o.analysis, UNITS), amended.versions[status.version - 1]!.plan, status, 2));
    }
    expect(pages[0]!.caseMix!.heading).toContain('to the pooled case mix of all sites');
    expect(pages[1]!.caseMix!.heading).toContain('to the case mix of site = site-b');
  });
});

describe('the page: the stratum rows first, crude and standardised side by side, n, unit and method beside every number', () => {
  it('the primary analysis, pooled standard', async () => {
    const study = await opened();
    const r = computeResults((await openResults(study, ctx)).analysis, UNITS);
    const cm = pageVersion(r, study.versions[0]!.plan, resultsView(study).order[0]!, 1).caseMix!;
    expect(cm.heading).toBe('Site case mix: sensitivity of Product A by site, standardised to the pooled case mix of all sites');
    expect(cm.caution).toBe(
      'Standardisation answers what each site’s sensitivity would be with the same case mix. It does not fix a product that fails in one stratum: read the stratum rows first.',
    );
    const a = cm.analyses[0]!;
    expect(a.title).toBe('Primary analysis: intention-to-diagnose');
    const ids = a.measures.map((m) => m.id);
    expect(ids).toEqual([
      'casemix:intention-to-diagnose:site-a:stratum:large',
      'casemix:intention-to-diagnose:site-a:stratum:small',
      'casemix:intention-to-diagnose:site-b:stratum:large',
      'casemix:intention-to-diagnose:site-b:stratum:small',
      'casemix:intention-to-diagnose:site-a:crude',
      'casemix:intention-to-diagnose:site-a:standardised',
      'casemix:intention-to-diagnose:site-b:crude',
      'casemix:intention-to-diagnose:site-b:standardised',
      'casemix:intention-to-diagnose:difference',
      'casemix:intention-to-diagnose:mantel-haenszel',
    ]);
    const m = Object.fromEntries(a.measures.map((x) => [x.id, x]));
    expect(m['casemix:intention-to-diagnose:site-a:stratum:small']).toMatchObject({
      label: 'Sensitivity, site = site-a, lesion_size = small',
      shown: { value: '50.0%', n: '20 of 40 reference-positive exams in site = site-a, lesion_size = small; standard weight 31.6%', unit: 'exam' },
    });
    expect(m['casemix:intention-to-diagnose:site-a:stratum:small']!.shown.interval).toMatch(/^95% CI 35\.2% to 64\.8% \(Wilson, assumes independent exams\)$/);
    expect(m['casemix:intention-to-diagnose:site-a:crude']!.shown).toMatchObject({ value: '72.2%', n: '65 of 90 reference-positive exams at site = site-a, from 45 patients', unit: 'exam' });
    expect(m['casemix:intention-to-diagnose:site-a:crude']!.label).toBe('Crude sensitivity, site = site-a');
    const std = m['casemix:intention-to-diagnose:site-a:standardised']!;
    expect(std.label).toBe('Standardised sensitivity, site = site-a');
    expect(std.shown.value).toBe('77.4%');
    expect(std.shown.interval).toMatch(/^95% CI \d+\.\d% to \d+\.\d% \(patient bootstrap, resampled within site and stratum, 1000 resamples\)$/);
    expect(std.shown.other).toBe('95% CI 69.9% to 84.9% (Wald, delta method)');
    expect(std.shown.n).toBe('90 reference-positive exams at site = site-a in 2 strata, from 45 patients');
    expect(m['casemix:intention-to-diagnose:site-b:standardised']!.shown.value).toBe('75.8%');
    const diff = m['casemix:intention-to-diagnose:difference']!;
    expect(diff.label).toBe('Difference of standardised sensitivity, site = site-a − site = site-b');
    expect(diff.shown.value).toBe('+1.6 percentage points');
    expect(diff.shown.other).toBe('95% CI −9.6 to +12.7 percentage points (Wald, delta method)');
    expect(diff.shown.interval).toMatch(/\(patient bootstrap, resampled within site and stratum, 1000 resamples\)$/);
    const mh = m['casemix:intention-to-diagnose:mantel-haenszel']!;
    expect(mh.label).toBe('Cross-check: Mantel-Haenszel risk difference, site = site-a − site = site-b');
    expect(mh.shown).toMatchObject({
      value: '+1.5 percentage points',
      interval: '95% CI −9.4 to +12.4 percentage points (Mantel-Haenszel, Sato variance; weights from the data, not pre-specified)',
      other: null,
      n: '90 and 100 reference-positive exams at site = site-a and site = site-b, over 2 strata',
      unit: 'exam',
    });
    expect(a.notes).toEqual(['1 reference-positive exam without a site or lesion_size value left out.']);
    for (const x of cm.analyses)
      for (const y of x.measures) for (const part of ['value', 'interval', 'n', 'unit'] as const) expect(y.shown[part], `${y.id} ${part}`).not.toBe('');
  });
});
