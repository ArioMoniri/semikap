/**
 * The pre-specified subgroup in the results engine and on the results page
 * (#258 slice S4; evaluation review §2.3; medical review P4; decision 1).
 *
 * External references: tests/fixtures/results-engine/subgroup-refs.json,
 * written by `python3 scripts/stats_refs_s4.py` from the S2 fixture
 * tests/fixtures/results-engine/units.json (60 made-up exams of 30 patients,
 * pure math, no images):
 * - Newcombe hybrid score (method 10) of B − A: statsmodels
 *   `confint_proportions_2indep(method='newcomb')`;
 * - Wilson per group: statsmodels `proportion_confint(method='wilson')`;
 * - the patient bootstrap of B − A: an independent Python port of
 *   cluster-bootstrap.ts, stratified by group when no patient is in both.
 *
 * Two comparisons: `site` (every patient at one site, so the bootstrap is
 * stratified by group) and `shift`, a field the test derives from the exam
 * number exactly as the script does (patients in both groups, so the
 * bootstrap resamples patients across both and the Newcombe note says the
 * groups are not independent).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildDataFingerprint, type DataFingerprint, type FileFingerprint } from '../src/lib/plan/fingerprint';
import { resultsView } from '../src/lib/plan/gate';
import { draftPlan, type AnalysisPlan, type SubgroupPlan } from '../src/lib/plan/plan';
import { amendStudy, createStudy, lockStudy, openResults, type Study, type StudyContext } from '../src/lib/plan/study';
import { computeResults, type StudyResults } from '../src/lib/results/engine';
import { pageVersion } from '../src/lib/results/page';
import { mulberry32 } from '../src/lib/stats/paired-tests';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';
import type { EvalUnit } from '../src/lib/study/eval-unit';

const FIX = join(__dirname, 'fixtures', 'results-engine');
const BASE = JSON.parse(readFileSync(join(FIX, 'units.json'), 'utf8')) as EvalUnit[];
/** The `shift` field of scripts/stats_refs_s4.py: night when the exam number is a multiple of 3. */
const UNITS: EvalUnit[] = BASE.map((u) => ({ ...u, strata: { ...u.strata, shift: Number(u.unitId.slice(1)) % 3 === 0 ? 'night' : 'day' } }));

type Group = { value: string; units: number; clusters: number; x: number; n: number; low: number; high: number };
type Cmp = {
  units: number;
  other: number;
  groupA: Group;
  groupB: Group;
  difference: number;
  newcombe: { low: number; high: number };
  boot: { low: number; high: number; valid: number; degenerate: number; clusters: number; stratified: boolean; clustersInBothGroups: number };
};
const REFS = JSON.parse(readFileSync(join(FIX, 'subgroup-refs.json'), 'utf8')) as {
  alpha: number;
  resamples: number;
  seed: number;
  comparisons: Record<'site' | 'shift', Record<'intention-to-diagnose' | 'exclude', Cmp>>;
};

const h = (c: string) => c.repeat(64);
const ctx: StudyContext = { actor: 'Dr A', now: '2026-12-01T10:00:00.000Z', appVersion: '0.22.0', statsVersion: STATS_MODULE_VERSION };
const file = (role: FileFingerprint['role'], c: string, productId: string | null = null): FileFingerprint => ({
  role,
  productId,
  format: 'csv',
  size: 100,
  bytesSha256: h(c),
  contentSha256: h(c),
});
const DATA: DataFingerprint = buildDataFingerprint([file('cases', 'a'), file('reference', 'b'), file('output', 'c', 'A'), file('output', 'd', 'B')]);

const SITE: SubgroupPlan = {
  field: 'site',
  groupA: 'site-1',
  groupB: 'site-2',
  metric: 'sensitivity',
  productId: 'A',
  margin: 0.1,
  verdictRule: 'newcombe-lower-above-minus-margin',
  interval: 'newcombe-independent',
  minN: 10,
};

function plan(subgroup: SubgroupPlan | null = SITE): AnalysisPlan {
  const p = draftPlan({
    title: 'Chest X-ray triage, 2026 cohort',
    domain: 'radiology',
    intendedUse: 'Flag adult chest radiographs with a suspected nodule for priority reading.',
    population: { description: 'Adults, consecutive outpatient exams', sites: ['site-1', 'site-2'] },
    products: [
      { id: 'A', name: 'Product A', version: '3.1' },
      { id: 'B', name: 'Product B', version: '1.0' },
    ],
    productUnderTest: 'A',
  });
  return {
    ...p,
    thresholds: [
      { productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' },
      { productId: 'B', threshold: 0.4, positiveWhen: 'score>=threshold' },
    ],
    subgroup,
    bootstrap: { resamples: REFS.resamples, seed: REFS.seed, cluster: 'patient' },
    alpha: REFS.alpha,
  };
}

async function opened(p: AnalysisPlan = plan()): Promise<Study> {
  const s = await lockStudy(await createStudy(p, { ...ctx, id: 'study_s4' }), DATA, ctx);
  return (await openResults(s, ctx)).study;
}
async function results(p: AnalysisPlan = plan(), units: readonly EvalUnit[] = UNITS): Promise<StudyResults> {
  const s = await lockStudy(await createStudy(p, { ...ctx, id: 'study_s4' }), DATA, ctx);
  return computeResults((await openResults(s, ctx)).analysis, units);
}
const close = (a: number | null, b: number, tol: number) => {
  expect(a).not.toBeNull();
  expect(Math.abs(a! - b), `${a} vs ${b}`).toBeLessThanOrEqual(tol);
};

describe('the engine computes the declared subgroup, against the references', () => {
  for (const field of ['site', 'shift'] as const) {
    for (const rule of ['intention-to-diagnose', 'exclude'] as const) {
      it(`${field}, ${rule}`, async () => {
        const ref = REFS.comparisons[field][rule];
        const sg: SubgroupPlan = field === 'site' ? SITE : { ...SITE, field: 'shift', groupA: 'day', groupB: 'night' };
        const r = await results(plan(sg));
        const s = r.subgroup!;
        expect(s).toMatchObject({ field, groupA: ref.groupA.value, groupB: ref.groupB.value, metric: 'sensitivity', productId: 'A', margin: 0.1, minN: 10, unit: 'exam', denominatorLabel: 'reference-positive exams' });
        const a = s.analyses.find((x) => x.failureRule === rule)!;
        expect(a.role).toBe(rule === 'intention-to-diagnose' ? 'primary' : 'sensitivity-analysis');
        expect(a.units).toBe(ref.units);
        expect(a.otherUnits).toBe(ref.other);
        for (const [mine, theirs] of [
          [a.groupA, ref.groupA],
          [a.groupB, ref.groupB],
        ] as const) {
          expect(mine).toMatchObject({ value: theirs.value, units: theirs.units, clusters: theirs.clusters, numerator: theirs.x, denominator: theirs.n });
          close(mine.estimate, theirs.x / theirs.n, 1e-15);
          close(mine.wilson.low, theirs.low, 1e-9);
          close(mine.wilson.high, theirs.high, 1e-9);
        }
        const d = a.difference;
        close(d.estimate, ref.difference, 1e-15);
        close(d.newcombe.low, ref.newcombe.low, 1e-9);
        close(d.newcombe.high, ref.newcombe.high, 1e-9);
        // The bootstrap port must agree to the last digit.
        expect(d.bootstrap.low).toBe(ref.boot.low);
        expect(d.bootstrap.high).toBe(ref.boot.high);
        expect(d.bootstrap).toMatchObject({ validDraws: ref.boot.valid, degenerateDraws: ref.boot.degenerate, clusters: ref.boot.clusters, B: REFS.resamples, seed: REFS.seed, resampled: 'patient' });
        expect(d.stratifiedByGroup).toBe(ref.boot.stratified);
        expect(a.clustersInBothGroups).toBe(ref.boot.clustersInBothGroups);
        expect(d.primaryInterval).toBe('newcombe-independent');
      });
    }
  }

  it('Newcombe says when its independence assumption does not hold', async () => {
    const site = (await results()).subgroup!.analyses[0]!.difference.newcombe.note;
    expect(site).toBe('Assumes independent exams; some patients have more than one exam.');
    const shift = (await results(plan({ ...SITE, field: 'shift', groupA: 'day', groupB: 'night' }))).subgroup!.analyses[0]!.difference.newcombe.note;
    expect(shift).toBe('Assumes independent exams; some patients have more than one exam, and 17 patients are in both groups.');
  });

  it('the plan chooses the primary interval: the cluster bootstrap when it says so', async () => {
    const r = await results(plan({ ...SITE, interval: 'cluster-bootstrap' }));
    expect(r.subgroup!.analyses[0]!.difference.primaryInterval).toBe('cluster-bootstrap');
  });

  it('specificity counts reference-negative exams', async () => {
    const r = await results(plan({ ...SITE, metric: 'specificity' }));
    const a = r.subgroup!.analyses[0]!;
    expect(r.subgroup!.denominatorLabel).toBe('reference-negative exams');
    const negA = UNITS.filter((u) => u.reference.positive === false && u.strata.site === 'site-1').length;
    expect(a.groupA.denominator).toBe(negA);
  });

  it('shuffled rows give identical subgroup results', async () => {
    const a = await results();
    const rng = mulberry32(7);
    const rows = [...UNITS];
    for (let i = rows.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [rows[i], rows[j]] = [rows[j]!, rows[i]!];
    }
    expect((await results(plan(), rows)).subgroup).toStrictEqual(a.subgroup);
  });

  it('units in neither group, or without the field, are left out of both groups and counted', async () => {
    const units = UNITS.map((u, i) => (i === 0 ? { ...u, strata: { ...u.strata, site: 'site-3' } } : i === 1 ? { ...u, strata: {} } : u));
    const a = (await results(plan(), units)).subgroup!.analyses[0]!;
    expect(a.otherUnits).toBe(2);
    expect(a.groupA.units + a.groupB.units + a.otherUnits).toBe(a.units);
  });

  it('a field no unit has gives empty groups, not an error', async () => {
    const r = await results(plan({ ...SITE, field: 'density', groupA: 'A', groupB: 'D' }));
    const a = r.subgroup!.analyses[0]!;
    expect(a.groupA.denominator).toBe(0);
    expect(a.groupA.estimate).toBeNull();
    expect(a.difference.estimate).toBeNull();
    expect(a.difference.newcombe.low).toBeNull();
    expect(a.otherUnits).toBe(a.units);
  });
});

describe('a subgroup the plan does not declare never gets a result or a verdict', () => {
  it('no subgroup in the plan: no `subgroup` in the results (the S2 digest pin is unchanged) and none on the page', async () => {
    const study = await opened(plan(null));
    const r = computeResults((await openResults(study, ctx)).analysis, UNITS);
    expect('subgroup' in r).toBe(false);
    const page = pageVersion(r, study.versions[0]!.plan, resultsView(study).order[0]!, 1);
    expect(page.subgroup).toBeNull();
  });
  it('only the declared field and groups are compared', async () => {
    const r = await results();
    expect(r.subgroup!.field).toBe('site');
    expect(r.subgroup!.analyses.every((a) => a.groupA.value === 'site-1' && a.groupB.value === 'site-2')).toBe(true);
  });
});

describe('the page: verdict, rule text, and every number with its n, unit and method', () => {
  it('site, minN 10, δ 10 points: B − A is +10.0 points, 95% CI −16.1 to +38.7 (Newcombe), so Inconclusive', async () => {
    const study = await opened();
    const r = computeResults((await openResults(study, ctx)).analysis, UNITS);
    const page = pageVersion(r, study.versions[0]!.plan, resultsView(study).order[0]!, 1);
    const sg = page.subgroup!;
    expect(sg.verdict.kind).toBe('inconclusive');
    expect(sg.verdict.headline).toBe('Inconclusive for site = site-2');
    expect(sg.verdict.detail).toBe(
      'The 95% interval of site = site-2 − site = site-1 is −16.1 to +38.7 percentage points (Newcombe hybrid score, independent groups, assumes independent exams): it crosses −10 percentage points.',
    );
    expect(sg.verdict.note).toBeNull();
    expect(sg.heading).toBe('Pre-specified subgroup: sensitivity of Product A, site = site-2 compared with site = site-1');
    expect(sg.rule[0]).toMatch(/^Sensitivity of Product A in site = site-2 \(group B\) compared with site = site-1 \(group A\)/);
    const primary = sg.analyses[0]!;
    expect(primary.title).toBe('Primary analysis: intention-to-diagnose');
    expect(sg.analyses[1]!.title).toBe('Sensitivity analysis: exams with no output left out');
    const m = Object.fromEntries(primary.measures.map((x) => [x.id, x]));
    expect(Object.keys(m)).toEqual(['subgroup:intention-to-diagnose:group-b', 'subgroup:intention-to-diagnose:group-a', 'subgroup:intention-to-diagnose:difference']);
    expect(m['subgroup:intention-to-diagnose:group-b']!.label).toBe('Sensitivity, site = site-2');
    expect(m['subgroup:intention-to-diagnose:group-b']!.shown).toEqual({
      value: '93.3%',
      interval: '95% CI 70.2% to 98.8% (Wilson, assumes independent exams)',
      other: null,
      n: '14 of 15 reference-positive exams in site = site-2; the group has 32 exams from 15 patients',
      unit: 'exam',
    });
    expect(m['subgroup:intention-to-diagnose:group-a']!.shown.n).toBe('10 of 12 reference-positive exams in site = site-1; the group has 26 exams from 15 patients');
    const diff = m['subgroup:intention-to-diagnose:difference']!;
    expect(diff.label).toBe('Difference, site = site-2 − site = site-1');
    expect(diff.shown).toEqual({
      value: '+10.0 percentage points',
      interval: '95% CI −16.1 to +38.7 percentage points (Newcombe hybrid score, independent groups, assumes independent exams)',
      other: '95% CI −12.5 to +37.5 percentage points (patient bootstrap, stratified by group)',
      n: '15 and 12 reference-positive exams in site = site-2 and site = site-1; 58 exams from 30 patients in the two groups',
      unit: 'exam',
    });
    for (const a of sg.analyses)
      for (const x of a.measures) for (const part of ['value', 'interval', 'n', 'unit'] as const) expect(x.shown[part], `${x.id} ${part}`).not.toBe('');
  });

  it('not enough data names the group and the count', async () => {
    const study = await opened(plan({ ...SITE, minN: 13 }));
    const r = computeResults((await openResults(study, ctx)).analysis, UNITS);
    const v = pageVersion(r, study.versions[0]!.plan, resultsView(study).order[0]!, 1).subgroup!.verdict;
    expect(v.kind).toBe('not-enough-data');
    expect(v.headline).toBe('Not enough data');
    expect(v.detail).toBe('site = site-1 has 12 reference-positive exams; the plan needs at least 13 in each group.');
  });

  it('the cluster bootstrap as the plan’s interval decides the verdict, and is named beside it', async () => {
    const study = await opened(plan({ ...SITE, interval: 'cluster-bootstrap', margin: 0.2 }));
    const r = computeResults((await openResults(study, ctx)).analysis, UNITS);
    const sg = pageVersion(r, study.versions[0]!.plan, resultsView(study).order[0]!, 1).subgroup!;
    // −12.5 to +37.5 points: the whole interval is above −20 points.
    expect(sg.verdict.headline).toBe('No shortfall larger than 20 percentage points in site = site-2');
    const diff = sg.analyses[0]!.measures.find((x) => x.id.endsWith(':difference'))!;
    expect(diff.shown.interval).toBe('95% CI −12.5 to +37.5 percentage points (patient bootstrap, stratified by group)');
    expect(diff.shown.other).toBe('95% CI −16.1 to +38.7 percentage points (Newcombe hybrid score, independent groups, assumes independent exams)');
  });
});

describe('changing the subgroup is an amendment, and its verdict follows decision 1', () => {
  it('an amendment after results were seen: version 1 keeps its subgroup verdict, version 2 gets none', async () => {
    const v1 = await opened();
    const amended = await amendStudy(v1, { plan: { ...v1.versions[0]!.plan, subgroup: { ...SITE, margin: 0.2 } }, reason: 'The protocol states a 20 point margin, not 10.' }, ctx);
    expect(amended.versions[1]!.classification).toBe('amendment');
    expect(amended.versions[1]!.changedFields).toContain('subgroup');
    const view = resultsView(amended);
    const pages = [];
    for (const status of view.order) {
      const o = await openResults(amended, { ...ctx, version: status.version });
      const r = computeResults(o.analysis, UNITS);
      pages.push(pageVersion(r, amended.versions[status.version - 1]!.plan, status, 2));
    }
    expect(pages[0]!.version).toBe(1);
    expect(pages[0]!.subgroup!.verdict.kind).toBe('inconclusive');
    expect(pages[1]!.version).toBe(2);
    expect(pages[1]!.subgroup!.verdict.kind).toBe('withheld');
    expect(pages[1]!.subgroup!.verdict.headline).toBe('No verdict: secondary analysis, plan amended after results were seen');
    expect(pages[1]!.subgroup!.verdict.detail).toBeNull();
  });
});
