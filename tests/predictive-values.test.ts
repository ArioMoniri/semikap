/**
 * PPV and NPV at a prevalence declared in the plan, beside the study's own
 * (#288 E10).
 *
 * External reference: tests/fixtures/predictive-values/refs.json, written by
 * `Rscript scripts/stats_refs_e10.R` (R 4.3.3, bdpv 1.4, jsonlite 2.1.0):
 * - PPV = Se·p / (Se·p + (1 − Sp)(1 − p)), NPV = Sp(1 − p) / (Sp(1 − p) +
 *   (1 − Se)·p), in base R;
 * - the logit intervals of Mercaldo, Lau & Zhou (2007, Stat Med 26:2170):
 *   bdpv `BDtest`, two-sided (plain logit, or the adjusted logit when a count
 *   of the 2 × 2 table is 0), checked in the script against the paper's
 *   formulas by hand to 1e-12;
 * - the study's own PPV and NPV with Wilson: `prop.test(correct = FALSE)`;
 * on the tables of the results engine's fixture (Product A at 0.5, Product B
 * at 0.4), the Ki-67 table at 5% and 30%, both failure rules, and hand-made
 * tables with a count of 0. What depends on the app's normal quantile agrees
 * to about 1e-9, as with SciPy.
 *
 * The bootstrap intervals are checked against E9's exhaustive reference in
 * tests/exhaustive-bootstrap.test.ts.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildDataFingerprint, type FileFingerprint } from '../src/lib/plan/fingerprint';
import { classifyChange, planSha256 } from '../src/lib/plan/lock';
import { draftPlan, OPTIONAL_PLAN_FIELDS, validatePlan, type AnalysisPlan, type DeclaredPrevalence } from '../src/lib/plan/plan';
import { amendStudy, createStudy, lockStudy, type StudyContext } from '../src/lib/plan/study';
import { computeStudyResults, resultsDigest, type StudyResults } from '../src/lib/results/engine';
import { predictivePage, prevalenceText } from '../src/lib/results/format-predictive';
import { logitPredictiveInterval, npvAt, ppvAt, predictiveValues, type PredictiveValues } from '../src/lib/results/predictive';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';
import type { EvalUnit } from '../src/lib/study/eval-unit';

type At = { prevalence: number; ppv: number; npv: number; ppvLogit: [number, number]; npvLogit: [number, number]; method: 'logit' | 'adjusted-logit' };
type TableRef = {
  name: string;
  tp: number;
  fn: number;
  fp: number;
  tn: number;
  conf: number;
  sensitivity: number;
  specificity: number;
  studyPpv: number;
  studyPpvWilson: [number, number];
  studyNpv: number;
  studyNpvWilson: [number, number];
  at: At[];
};
const REFS = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'predictive-values', 'refs.json'), 'utf8')) as { r: string; bdpv: string; prevalences: number[]; tables: TableRef[] };
const ref = (name: string) => REFS.tables.find((t) => t.name === name)!;

const PREVALENCES: DeclaredPrevalence[] = [
  { label: 'screening', value: 0.005, source: 'Regional cancer registry, 2024 annual report' },
  { label: 'referral clinic', value: 0.08, source: 'Department audit, 2025' },
  { label: 'high risk', value: 0.25, source: 'Published cohort' },
];

const h = (c: string) => c.repeat(64);
const ctx: StudyContext = { actor: 'Dr A', now: '2026-12-28T10:00:00.000Z', appVersion: '0.22.0', statsVersion: STATS_MODULE_VERSION };
const file = (role: FileFingerprint['role'], c: string, productId: string | null = null): FileFingerprint => ({ role, productId, format: 'csv', size: 100, bytesSha256: h(c), contentSha256: h(c) });

// ---------------------------------------------------------------------------
// The results engine's fixture (yes/no)
// ---------------------------------------------------------------------------

const ENGINE = join(__dirname, 'fixtures', 'results-engine');
const ENGINE_UNITS = JSON.parse(readFileSync(join(ENGINE, 'units.json'), 'utf8')) as EvalUnit[];
const ENGINE_REFS = JSON.parse(readFileSync(join(ENGINE, 'refs.json'), 'utf8')) as { alpha: number; seed: number; resamples: number };
const ENGINE_DATA = buildDataFingerprint([file('cases', 'a'), file('reference', 'b'), file('output', 'c', 'A'), file('output', 'd', 'B')]);

function yesNoPlan(prevalences?: DeclaredPrevalence[]): AnalysisPlan {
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
    endpoints: { primary: { id: 'primary', metric: 'sensitivity', productId: 'A', target: null }, secondary: [{ id: 'sens-b', metric: 'sensitivity', productId: 'B', target: null }] },
    thresholds: [
      { productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' },
      { productId: 'B', threshold: 0.4, positiveWhen: 'score>=threshold' },
    ],
    bootstrap: { resamples: 200, seed: ENGINE_REFS.seed, cluster: 'patient' },
    alpha: ENGINE_REFS.alpha,
    ...(prevalences ? { prevalences } : {}),
  };
}

async function engineResults(prevalences?: DeclaredPrevalence[]): Promise<StudyResults> {
  const s = await lockStudy(await createStudy(yesNoPlan(prevalences), { ...ctx, id: 'study_e10' }), ENGINE_DATA, ctx);
  return computeStudyResults(s, ENGINE_UNITS, ctx);
}

// ---------------------------------------------------------------------------
// The Ki-67 table (scored)
// ---------------------------------------------------------------------------

const KI67: EvalUnit[] = readFileSync(join(__dirname, 'fixtures', 'continuous-agreement', 'ki67.csv'), 'utf8')
  .trim()
  .split('\n')
  .slice(1)
  .map((l) => {
    const [slide, patient, r, prod] = l.split(',');
    const v = (t: string | undefined) => (t === undefined || t === '' ? null : Number(t));
    return { unitId: slide!, clusterId: patient!, level: 'slide' as const, strata: {}, reference: { positive: null, score: v(r) }, scores: { A: v(prod) } };
  });

function scoredPlan(prevalences?: DeclaredPrevalence[]): AnalysisPlan {
  const p = draftPlan({
    title: 'Ki-67 in breast biopsies, local check',
    domain: 'pathology',
    intendedUse: 'Score Ki-67 in invasive breast carcinoma biopsies as the percent of positive tumour cells.',
    population: { description: 'Made-up biopsies', sites: ['site-1'] },
    products: [{ id: 'A', name: 'Product A', version: '1.0' }],
    productUnderTest: 'A',
  });
  return {
    ...p,
    scoring: {
      marker: 'ki67',
      antibody: { clone: 'MIB-1' },
      platform: 'Automated stainer, laboratory protocol 4',
      tissue: 'Breast, invasive carcinoma, core biopsy',
      method: 'global',
      guideline: { id: 'ikwg-ki67', year: 2021 },
      scale: {
        kind: 'continuous',
        measure: 'percent-positive-cells',
        min: 0,
        max: 100,
        cutoffs: [
          { value: 5, equalGoes: 'lower' },
          { value: 30, equalGoes: 'upper' },
        ],
        differences: { kind: 'absolute', logOffset: null },
      },
      primaryCutoff: 1,
      region: { source: 'whole-slide', label: null, annotationSha256: null },
    },
    bootstrap: { resamples: 200, seed: 288, cluster: 'patient' },
    ...(prevalences ? { prevalences } : {}),
  };
}

async function scoredResultsOf(prevalences?: DeclaredPrevalence[]): Promise<StudyResults> {
  const data = buildDataFingerprint([file('cases', 'a'), file('reference', 'b'), file('output', 'c', 'A')]);
  const s = await lockStudy(await createStudy(scoredPlan(prevalences), { ...ctx, id: 'study_e10k' }), data, ctx);
  return computeStudyResults(s, KI67, ctx);
}

/** The engine's predictive values against one R table. */
function expectTable(pv: PredictiveValues, r: TableRef) {
  expect(pv.table).toEqual({ tp: r.tp, fn: r.fn, fp: r.fp, tn: r.tn });
  expect(pv.prevalenceSource).toBe('plan');
  expect(pv.ppv.estimate!).toBeCloseTo(r.studyPpv, 12);
  expect(pv.npv.estimate!).toBeCloseTo(r.studyNpv, 12);
  expect(pv.ppv.wilson.low!).toBeCloseTo(r.studyPpvWilson[0], 9);
  expect(pv.ppv.wilson.high!).toBeCloseTo(r.studyPpvWilson[1], 9);
  expect(pv.npv.wilson.low!).toBeCloseTo(r.studyNpvWilson[0], 9);
  expect(pv.npv.wilson.high!).toBeCloseTo(r.studyNpvWilson[1], 9);
  expect(pv.declared.map((d) => d.prevalence)).toEqual(r.at.map((a) => a.prevalence));
  pv.declared.forEach((d, i) => {
    const a = r.at[i]!;
    expect(d.ppv.estimate!).toBeCloseTo(a.ppv, 12);
    expect(d.npv.estimate!).toBeCloseTo(a.npv, 12);
    expect(d.ppv.logit.method).toBe(a.method);
    expect(d.npv.logit.method).toBe(a.method);
    expect(d.ppv.logit.low!).toBeCloseTo(a.ppvLogit[0], 8);
    expect(d.ppv.logit.high!).toBeCloseTo(a.ppvLogit[1], 8);
    expect(d.npv.logit.low!).toBeCloseTo(a.npvLogit[0], 8);
    expect(d.npv.logit.high!).toBeCloseTo(a.npvLogit[1], 8);
    expect(d.ppv.primaryInterval).toBe('cluster-bootstrap');
    expect(d.ppv.bootstrap.estimable).toBe(true);
    expect(d.ppv.bootstrap.low!).toBeLessThanOrEqual(d.ppv.estimate! + 1e-12);
    expect(d.ppv.bootstrap.high!).toBeGreaterThanOrEqual(d.ppv.estimate! - 1e-12);
  });
}

describe('PPV and NPV at a prevalence: the formulas against R (bdpv 1.4)', () => {
  it('the reference file is R’s', () => {
    expect(REFS.r).toMatch(/^R version 4\.3\.3/);
    expect(REFS.bdpv).toBe('1.4');
    expect(REFS.tables.length).toBeGreaterThanOrEqual(13);
  });

  for (const r of REFS.tables) {
    it(`${r.name}: Bayes' theorem and the Mercaldo, Lau & Zhou logit interval${r.at[0]!.method === 'adjusted-logit' ? ' (adjusted: a count is 0)' : ''}`, () => {
      for (const a of r.at) {
        expect(ppvAt(r.sensitivity, r.specificity, a.prevalence)).toBeCloseTo(a.ppv, 12);
        expect(npvAt(r.sensitivity, r.specificity, a.prevalence)).toBeCloseTo(a.npv, 12);
        const t = { tp: r.tp, fn: r.fn, fp: r.fp, tn: r.tn };
        const p = logitPredictiveInterval(t, a.prevalence, 'ppv', 1 - r.conf);
        const n = logitPredictiveInterval(t, a.prevalence, 'npv', 1 - r.conf);
        expect(p.method).toBe(a.method);
        expect(p.low!).toBeCloseTo(a.ppvLogit[0], 8);
        expect(p.high!).toBeCloseTo(a.ppvLogit[1], 8);
        expect(n.low!).toBeCloseTo(a.npvLogit[0], 8);
        expect(n.high!).toBeCloseTo(a.npvLogit[1], 8);
      }
    });
  }

  it('0/0 is not estimable, never 0; a table with no reference-positive unit has no logit interval', () => {
    expect(ppvAt(0, 1, 0.1)).toBeNaN();
    expect(npvAt(1, 0, 0.1)).toBeNaN();
    expect(ppvAt(1, 1, 0.1)).toBe(1);
    expect(logitPredictiveInterval({ tp: 0, fn: 0, fp: 3, tn: 9 }, 0.1, 'ppv', 0.05)).toEqual({ method: 'adjusted-logit', low: null, high: null });
  });
});

describe('the results engine: yes/no plan (the results engine fixture)', () => {
  it('every product with a threshold, both failure rules, against R', async () => {
    const r = await engineResults(PREVALENCES);
    for (const [pi, name] of [
      [0, 'Product A'],
      [1, 'Product B'],
    ] as const) {
      for (const a of r.products[pi]!.analyses) expectTable(a.predictive!, ref(`engine ${name} ${a.failureRule}`));
    }
    const a = r.products[0]!.analyses[0]!.predictive!;
    expect(a.declared.map((d) => [d.label, d.source])).toEqual(PREVALENCES.map((d) => [d.label, d.source]));
    expect(a.ppv).toMatchObject({ metric: 'ppv', label: 'PPV in this study', denominatorLabel: 'exams called positive by the product', unit: 'exam' });
    expect(a.npv).toMatchObject({ metric: 'npv', label: 'NPV in this study', denominatorLabel: 'exams called negative by the product' });
    // Some patients have two exams: the bootstrap is the study PPV's primary interval, as for sensitivity.
    expect(r.units.severalUnitsPerCluster).toBe(true);
    expect(a.ppv.primaryInterval).toBe(r.products[0]!.analyses[0]!.sensitivity!.primaryInterval);
    expect(a.studyPrevalence).toEqual({ numerator: 27, denominator: 58, estimate: 27 / 58 });
  });

  it('a plan without prevalences gives the results it gave before, to the byte: no key, the same numbers', async () => {
    const without = await engineResults();
    const withP = await engineResults(PREVALENCES);
    for (const p of without.products) for (const a of p.analyses) expect('predictive' in a).toBe(false);
    const strip = (r: StudyResults) => JSON.stringify({ ...r, lockSha256: '', planSha256: '', products: r.products.map((p) => ({ ...p, analyses: p.analyses.map(({ predictive: _p, ...a }) => a) })) });
    expect(strip(withP)).toBe(strip(without));
    expect(await resultsDigest(withP)).not.toBe(await resultsDigest(without));
  });

  it('a product with no threshold gets no predictive values', async () => {
    const p = yesNoPlan(PREVALENCES);
    const plan: AnalysisPlan = { ...p, endpoints: { primary: p.endpoints.primary, secondary: [{ id: 'auc-b', metric: 'auc', productId: 'B', target: null }] }, thresholds: [p.thresholds[0]!] };
    expect(validatePlan(plan)).toEqual([]);
    const s = await lockStudy(await createStudy(plan, { ...ctx, id: 'study_e10b' }), ENGINE_DATA, ctx);
    const r = computeStudyResults(s, ENGINE_UNITS, ctx);
    expect(r.products[0]!.analyses[0]!.predictive).toBeDefined();
    expect('predictive' in r.products[1]!.analyses[0]!).toBe(false);
  });
});

describe('the results engine: scored plan (Ki-67 at 5% and 30%)', () => {
  it('at each cut-off, both failure rules, against R; the upper side is positive', async () => {
    const r = await scoredResultsOf(PREVALENCES);
    for (const c of r.scored!.products[0]!.cutoffs) {
      for (const a of c.analyses) expectTable(a.predictive!, ref(`ki67 ${c.value} ${a.failureRule}`));
    }
    const at30 = r.scored!.products[0]!.cutoffs[0]!.analyses[0]!.predictive!;
    expect(at30.ppv.label).toBe('PPV at the 30% cut-off in this study');
    expect(at30.sensitivity.denominatorLabel).toBe('slides at 30% or more by the reference');
    expect(at30.ppv.denominatorLabel).toBe('slides at 30% or more by the product');
    expect(at30.positiveIs).toBe('at 30% or more by the reference');
  });

  it('without prevalences: no key, the same numbers', async () => {
    const without = await scoredResultsOf();
    const withP = await scoredResultsOf(PREVALENCES);
    for (const c of without.scored!.products[0]!.cutoffs) for (const a of c.analyses) expect('predictive' in a).toBe(false);
    const strip = (r: StudyResults) =>
      JSON.stringify({
        ...r,
        lockSha256: '',
        planSha256: '',
        scored: { ...r.scored!, products: r.scored!.products.map((p) => ({ ...p, cutoffs: p.cutoffs.map((c) => ({ ...c, analyses: c.analyses.map(({ predictive: _p, ...a }) => a) })) })) },
      });
    expect(strip(withP)).toBe(strip(without));
  });
});

// ---------------------------------------------------------------------------
// The HER2 table (scored, ordinal, #288 E3)
// ---------------------------------------------------------------------------

const HER2_LEVELS = ['0', '1+', '2+', '3+'];
const HER2: EvalUnit[] = readFileSync(join(__dirname, 'fixtures', 'ordinal-agreement', 'her2.csv'), 'utf8')
  .trim()
  .split('\n')
  .slice(1)
  .map((l) => {
    const [slide, patient, r, prod] = l.split(',');
    const rank = (t: string | undefined) => (t === undefined || t === '' ? null : HER2_LEVELS.indexOf(t));
    return { unitId: slide!, clusterId: patient!, level: 'slide' as const, strata: {}, reference: { positive: null, score: rank(r) }, scores: { A: rank(prod) } };
  });

function ordinalPlan(prevalences?: DeclaredPrevalence[]): AnalysisPlan {
  const p = scoredPlan(prevalences);
  return {
    ...p,
    title: 'HER2 in breast biopsies, local check',
    scoring: {
      ...p.scoring!,
      marker: 'her2',
      antibody: { clone: '4B5' },
      guideline: { id: 'asco-cap-her2', year: 2018 },
      scale: { kind: 'ordinal', levels: HER2_LEVELS, cutoffs: ['1+', '3+'], weights: 'quadratic' },
      primaryCutoff: 0,
    },
  };
}

async function ordinalResultsOf(prevalences?: DeclaredPrevalence[]): Promise<StudyResults> {
  const data = buildDataFingerprint([file('cases', 'a'), file('reference', 'b'), file('output', 'c', 'A')]);
  const s = await lockStudy(await createStudy(ordinalPlan(prevalences), { ...ctx, id: 'study_e10h' }), data, ctx);
  return computeStudyResults(s, HER2, ctx);
}

describe('the results engine: scored plan on an ordinal scale (HER2 at 1+ and 3+)', () => {
  // An ordinal cut-off is a level ("1+ or higher" against "0"), so it has a 2 × 2 table, a sensitivity and a
  // specificity like a continuous one: PPV and NPV at the declared prevalences apply to it the same way.
  it('at each cut-off, both failure rules, against R; that level or higher is positive', async () => {
    const r = await ordinalResultsOf(PREVALENCES);
    expect(r.scored!.kind).toBe('ordinal');
    expect(validatePlan(ordinalPlan(PREVALENCES))).toEqual([]);
    const cuts = ['1+', '3+'];
    for (const c of r.scored!.products[0]!.cutoffs) {
      for (const a of c.analyses) {
        expect(a.predictive!.table).toEqual({ tp: a.table.upperUpper, fn: a.table.upperLower, fp: a.table.lowerUpper, tn: a.table.lowerLower });
        expectTable(a.predictive!, ref(`her2 ${cuts[c.index]} ${a.failureRule}`));
      }
    }
    const at1 = r.scored!.products[0]!.cutoffs[0]!.analyses[0]!.predictive!;
    expect(at1.positiveIs).toBe(`at ${r.scored!.products[0]!.cutoffs[0]!.upper} by the reference`);
    const page = predictivePage(at1, 'A:cutoff-0:intention-to-diagnose', r.alpha, ` at the ${r.scored!.products[0]!.cutoffs[0]!.text} cut-off`);
    expect(page.heading).toBe(`Predictive values at the ${r.scored!.products[0]!.cutoffs[0]!.text} cut-off`);
    expect(page.declared).toHaveLength(2 * PREVALENCES.length);
  });

  it('without prevalences: no key, the same numbers, the ordinal block included', async () => {
    const without = await ordinalResultsOf();
    const withP = await ordinalResultsOf(PREVALENCES);
    for (const c of without.scored!.products[0]!.cutoffs) for (const a of c.analyses) expect('predictive' in a).toBe(false);
    const strip = (r: StudyResults) =>
      JSON.stringify({
        ...r,
        lockSha256: '',
        planSha256: '',
        scored: { ...r.scored!, products: r.scored!.products.map((p) => ({ ...p, cutoffs: p.cutoffs.map((c) => ({ ...c, analyses: c.analyses.map(({ predictive: _p, ...a }) => a) })) })) },
      });
    expect(strip(withP)).toBe(strip(without));
    expect(withP.scored!.products[0]!.ordinal).toEqual(without.scored!.products[0]!.ordinal);
  });
});

describe('the plan field', () => {
  it('is optional: a plan that leaves it out hashes as before, and validates', async () => {
    expect(OPTIONAL_PLAN_FIELDS).toContain('prevalences');
    const p = yesNoPlan();
    expect('prevalences' in p).toBe(false);
    expect(validatePlan(p)).toEqual([]);
    expect(await planSha256(p)).toBe(await planSha256(JSON.parse(JSON.stringify(p)) as AnalysisPlan));
    expect(await planSha256(yesNoPlan(PREVALENCES))).not.toBe(await planSha256(p));
    expect(validatePlan(yesNoPlan(PREVALENCES))).toEqual([]);
    expect(validatePlan(scoredPlan(PREVALENCES))).toEqual([]);
  });

  it('refuses, in plain words: null, an empty list, a value outside (0, 1), no label, no source, a repeated label, too many', () => {
    const with_ = (prevalences: unknown) => validatePlan({ ...yesNoPlan(), prevalences } as never);
    expect(with_(null)).toEqual(['prevalences: leave it out when the plan declares no prevalence']);
    expect(with_([])).toEqual(['prevalences needs at least 1 item']);
    expect(with_([{ label: 'screening', value: 0, source: 'Registry' }])).toEqual(['prevalences[0].value must be above 0']);
    expect(with_([{ label: 'screening', value: 1, source: 'Registry' }])).toEqual(['prevalences[0].value must be below 1']);
    expect(with_([{ label: 'screening', value: 8, source: 'Registry' }])).toEqual(['prevalences[0].value must be below 1']);
    expect(with_([{ label: ' ', value: 0.1, source: 'Registry' }])).toEqual(['prevalences[0].label must not be empty']);
    expect(with_([{ label: 'screening', value: 0.1, source: '' }])).toEqual(['prevalences[0].source must not be empty']);
    expect(with_([{ label: 'screening', value: 0.1 }])).toEqual(['prevalences[0].source is missing (use null when it does not apply)']);
    expect(with_([{ label: 'screening', value: 0.1, source: 'Registry', year: 2024 }])).toEqual(['prevalences[0].year is not a plan field']);
    expect(
      with_([
        { label: 'screening', value: 0.1, source: 'Registry' },
        { label: 'screening', value: 0.2, source: 'Paper' },
      ]),
    ).toEqual(['prevalences: the label "screening" is used twice']);
    expect(with_([{ label: 'x'.repeat(41), value: 0.1, source: 'Registry' }])).toEqual(['prevalences[0].label: keep the label short, 40 characters at most']);
    expect(with_([{ label: 'x', value: 0.1, source: 'y'.repeat(301) }])).toEqual(['prevalences[0].source: 300 characters at most']);
    expect(with_(Array.from({ length: 6 }, (_, i) => ({ label: `p${i}`, value: 0.1, source: 'Registry' })))).toEqual(['prevalences allows at most 5 items']);
    const noThreshold = { ...yesNoPlan(), endpoints: { primary: { id: 'primary', metric: 'auc', productId: 'A', target: null }, secondary: [] }, thresholds: [], prevalences: PREVALENCES };
    expect(validatePlan(noThreshold)).toEqual(['prevalences: PPV and NPV at a declared prevalence need a product with a threshold; set one, or leave prevalences out']);
  });

  it('adding, changing or removing it after the lock is an amendment, not a new study', async () => {
    const data = ENGINE_DATA;
    const dataSha256 = h('e');
    const prev = { plan: yesNoPlan(), data, dataSha256 };
    expect(classifyChange(prev, { plan: yesNoPlan(PREVALENCES), data, dataSha256 })).toEqual({ kind: 'amendment', changedFields: ['prevalences'], newStudyBecause: [] });
    expect(classifyChange({ plan: yesNoPlan(PREVALENCES), data, dataSha256 }, { plan: yesNoPlan(), data, dataSha256 })).toEqual({ kind: 'amendment', changedFields: ['prevalences'], newStudyBecause: [] });
    expect(classifyChange({ plan: yesNoPlan(PREVALENCES), data, dataSha256 }, { plan: yesNoPlan([PREVALENCES[0]!]), data, dataSha256 }).kind).toBe('amendment');
    // And the study takes the amendment, with its reason.
    const s = await lockStudy(await createStudy(yesNoPlan(), { ...ctx, id: 'study_e10a' }), data, ctx);
    const amended = await amendStudy(s, { plan: { ...s.versions[0]!.plan, prevalences: PREVALENCES }, data, reason: 'Add the screening and referral prevalences from the protocol.' }, ctx);
    expect(amended.versions).toHaveLength(2);
  });
});

describe('the page wording', () => {
  it('the study PPV and NPV first, then the declared rows, labelled secondary, said to come from the plan, each with both intervals named and its n', async () => {
    const r = await engineResults(PREVALENCES);
    const a = r.products[0]!.analyses[0]!;
    const page = predictivePage(a.predictive!, `A:${a.failureRule}`, r.alpha);
    expect(page.study.map((m) => m.id)).toEqual(['A:intention-to-diagnose:ppv', 'A:intention-to-diagnose:npv']);
    expect(page.study[0]!.shown.n).toBe('24 of 35 exams called positive by the product');
    expect(page.studyNote).toBe('In this study 27 of 58 exams are reference-positive, a prevalence of 46.6%. The study’s own PPV and NPV hold at that prevalence only.');
    expect(page.declaredHeading).toBe('Secondary: PPV and NPV at prevalences declared in the plan');
    expect(page.declaredNote).toContain('declared in the plan before the lock; they are not estimated from this study');
    expect(page.declaredNote).toContain('Mercaldo, Lau & Zhou (2007)');
    expect(page.sources).toEqual(['screening, 0.5%: Regional cancer registry, 2024 annual report', 'referral clinic, 8%: Department audit, 2025', 'high risk, 25%: Published cohort']);
    expect(page.declared.map((m) => m.id)).toEqual([0, 1, 2].flatMap((i) => [`A:intention-to-diagnose:ppv:declared-${i}`, `A:intention-to-diagnose:npv:declared-${i}`]));
    const ppv = page.declared[0]!;
    expect(ppv.label).toBe('PPV at 0.5% (screening)');
    expect(ppv.shown.value).toBe('1.2%');
    expect(ppv.shown.interval).toMatch(/^95% CI \d+\.\d% to \d+\.\d% \(patient bootstrap of sensitivity and specificity, transformed\)$/);
    expect(ppv.shown.other).toBe('95% CI 0.8% to 2.0% (logit, Mercaldo, Lau & Zhou 2007; assumes independent exams)');
    expect(ppv.shown.n).toBe('Sensitivity 24 of 27 reference-positive exams; specificity 20 of 31 reference-negative exams');
    // NPV at 0.5% is 99.91%: more decimals rather than "100.0%".
    const npv = page.declared[1]!;
    expect(npv.shown.value).toBe('99.91%');
    expect(npv.shown.other).toBe('95% CI 99.74% to 99.97% (logit, Mercaldo, Lau & Zhou 2007; assumes independent exams)');
    const all = JSON.stringify(page);
    for (const w of ['validated', 'approved', 'certified', 'pre-registered', 'proves', 'guarantees']) expect(all.toLowerCase()).not.toContain(w);
  });

  it('names the adjusted logit when a count of the table is 0, and gives the reason when a value is 0/0', () => {
    const t = ref('hand no false positive');
    // One unit per patient, so the Wilson interval is the study PPV's primary one.
    const rows = [
      ...Array.from({ length: t.tp }, () => ({ pos: true, call: true })),
      ...Array.from({ length: t.fn }, () => ({ pos: true, call: false })),
      ...Array.from({ length: t.fp }, () => ({ pos: false, call: true })),
      ...Array.from({ length: t.tn }, () => ({ pos: false, call: false })),
    ].map((r, i) => ({ ...r, id: `u${String(i).padStart(2, '0')}` }));
    const c = {
      alpha: 0.05,
      B: 200,
      seed: 1,
      clusterOf: (r: { id: string }) => r.id,
      resampled: 'unit' as const,
      several: false,
      primaryInterval: 'wilson' as const,
      unit: 'exam' as const,
      at: '',
      words: { positive: 'reference-positive exams', negative: 'reference-negative exams', calledPositive: 'exams called positive', calledNegative: 'exams called negative', positiveIs: 'reference-positive' },
    };
    const pv = predictiveValues(rows, (r) => r.pos, (r) => r.call, c, [PREVALENCES[1]!]);
    expectTable(pv, { ...t, at: [t.at[1]!] });
    const page = predictivePage(pv, 'A:exclude', 0.05);
    expect(page.declared[0]!.shown.other).toMatch(/\(adjusted logit, Mercaldo, Lau & Zhou 2007, as a count in the table is 0\)$/);
    // Every resample gives 100 % here: the interval has zero width and says so (UI test 2, finding 2).
    expect(page.declared[0]!.shown.interval).toMatch(/\(exam bootstrap of sensitivity and specificity, transformed; zero width: the resamples give no spread, so this interval does not show the uncertainty\)$/);
    // No false positive: the study's PPV is 7 of 7, with Wilson first.
    expect(page.study[0]!.shown).toMatchObject({ value: '100.0%', n: '7 of 7 exams called positive' });
    expect(page.study[0]!.shown.interval).toMatch(/\(Wilson\)$/);

    // Sensitivity 0 and specificity 1: PPV is 0/0 at any prevalence, and says why.
    const none = predictiveValues(rows.map((r) => ({ ...r, call: false })), (r) => r.pos, (r) => r.call, c, [PREVALENCES[1]!]);
    expect(none.declared[0]!.ppv.estimate).toBeNull();
    expect(none.declared[0]!.ppv.reason).toBe('Not estimable: sensitivity is 0 and specificity is 1, so the product calls nothing positive.');
    expect(predictivePage(none, 'A:exclude', 0.05).declared[0]!.shown).toMatchObject({ value: 'Not estimable', interval: none.declared[0]!.ppv.reason, other: null });
    expect(none.ppv.estimate).toBeNull();
    expect(none.ppv.reason).toBe('Not estimable: no exams called positive.');
  });

  it('a declared prevalence reads as it was declared', () => {
    expect(prevalenceText(0.005)).toBe('0.5%');
    expect(prevalenceText(0.08)).toBe('8%');
    expect(prevalenceText(0.0025)).toBe('0.25%');
    expect(prevalenceText(0.123456)).toBe('12.3456%');
  });
});
