/**
 * Scored endpoints on a continuous scale in the results engine (#288 E2):
 * agreement at the plan's cut-offs (primary at the primary cut-off), and on
 * the continuous scale Bland–Altman, Lin's CCC and ICC(A,1), for Ki-67 %,
 * the H-score and PD-L1 TPS.
 *
 * External references: tests/fixtures/continuous-agreement/refs.json, written
 * by `Rscript scripts/stats_refs_e2.R` (R 4.3.3) from the made-up tables of
 * scores beside it (ki67.csv, hscore.csv, tps.csv; pure numbers, no images):
 * - Bland–Altman bias and limits: base R `mean`, `sd`, `qnorm`, checked in the
 *   script against BlandAltmanLeh 0.3.1 `bland.altman.stats`; the bias's
 *   Student-t interval and the Bland & Altman (1999) interval of each limit
 *   by hand in base R (`qt`), because BlandAltmanLeh's limit intervals use
 *   the older SD·√(3/n) approximation;
 * - Lin's CCC and its Fisher-z interval: epiR 3.0.3 `epi.ccc(ci = "z-transform")`
 *   (its own R/epi.ccc.R, sourced: epiR needs sf, which would not install);
 * - ICC(A,1) and its F-based interval: irr 0.85 `icc(model = "twoway",
 *   type = "agreement", unit = "single")`;
 * - Wilson intervals at each cut-off: base R `prop.test(correct = FALSE)`.
 * The cluster bootstrap intervals are checked against the exhaustive
 * reference of E9 in tests/exhaustive-bootstrap.test.ts.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { iccA1, ICC_A1_FORM, limitsOfAgreement, linCccInterval } from '../src/lib/agreement/continuous';
import { buildDataFingerprint, type FileFingerprint } from '../src/lib/plan/fingerprint';
import { planSha256 } from '../src/lib/plan/lock';
import { draftPlan, validatePlan, type AnalysisPlan } from '../src/lib/plan/plan';
import { ORDINAL_NOT_COMPUTED, scoringWords, type ContinuousScale, type ScoringPlan } from '../src/lib/plan/scoring';
import { preLockChecklist } from '../src/lib/plan/gate';
import { createStudy, lockStudy, type StudyContext } from '../src/lib/plan/study';
import { computeStudyResults, ResultsInputError, resultsDigest, type ProportionMeasure, type StudyResults } from '../src/lib/results/engine';
import { ScoredInputError, scoredResults, type CutoffAnalysis } from '../src/lib/results/scored';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';
import type { EvalUnit } from '../src/lib/study/eval-unit';

const FIX = join(__dirname, 'fixtures', 'continuous-agreement');
type Ba = { n: number; bias: number; sd: number; z: number; loaLow: number; loaHigh: number; biasCi: number[]; loaLowCi: number[]; loaHighCi: number[] };
type Wil = { x: number; n: number; estimate: number | null; low: number | null; high: number | null };
type RuleRef = { upperUpper: number; upperLower: number; lowerUpper: number; lowerLower: number; sensitivity: Wil; specificity: Wil; overallAgreement: Wil };
interface SetRef {
  offset: number;
  pairs: number;
  linear: Ba;
  log: Ba;
  ccc: { estimate: number; low: number; high: number; pearson: number };
  icc: { estimate: number; low: number; high: number; f: number; df1: number; df2: number; p: number };
  cutoffs: { value: number; equalGoes: 'upper' | 'lower'; analyses: Record<'intention-to-diagnose' | 'exclude', RuleRef> }[];
}
const REFS = JSON.parse(readFileSync(join(FIX, 'refs.json'), 'utf8')) as { r: string; alpha: number } & Record<'ki67' | 'hscore' | 'tps', SetRef>;

/** A made-up table of scores as slide units: no reference score and no product score are null. */
function units(name: string): EvalUnit[] {
  const [, ...lines] = readFileSync(join(FIX, `${name}.csv`), 'utf8').trim().split('\n');
  return lines.map((l) => {
    const [slide, patient, ref, prod] = l.split(',');
    const num = (t: string | undefined) => (t === undefined || t === '' ? null : Number(t));
    return { unitId: slide!, clusterId: patient!, level: 'slide', strata: {}, reference: { positive: null, score: num(ref) }, scores: { A: num(prod) } };
  });
}

const h = (c: string) => c.repeat(64);
const ctx: StudyContext = { actor: 'Dr A', now: '2026-12-28T10:00:00.000Z', appVersion: '0.22.0', statsVersion: STATS_MODULE_VERSION };
const file = (role: FileFingerprint['role'], c: string, productId: string | null = null): FileFingerprint => ({ role, productId, format: 'csv', size: 100, bytesSha256: h(c), contentSha256: h(c) });
const DATA = buildDataFingerprint([file('cases', 'a'), file('reference', 'b'), file('output', 'c', 'A')]);

const ABSOLUTE = { kind: 'absolute', logOffset: null } as const;
const BASE: Omit<ScoringPlan, 'scale' | 'primaryCutoff'> = {
  marker: 'ki67',
  antibody: { clone: 'MIB-1' },
  platform: 'Automated stainer, laboratory protocol 4',
  tissue: 'Breast, invasive carcinoma, core biopsy',
  method: 'global',
  guideline: { id: 'ikwg-ki67', year: 2021 },
  region: { source: 'whole-slide', label: null, annotationSha256: null },
};
const SCORING: Record<'ki67' | 'hscore' | 'tps', ScoringPlan> = {
  ki67: {
    ...BASE,
    scale: { kind: 'continuous', measure: 'percent-positive-cells', min: 0, max: 100, cutoffs: [{ value: 5, equalGoes: 'lower' }, { value: 30, equalGoes: 'upper' }], differences: ABSOLUTE },
    primaryCutoff: 1,
  },
  hscore: {
    ...BASE,
    marker: 'er',
    antibody: { clone: 'SP1' },
    guideline: null,
    scale: { kind: 'continuous', measure: 'h-score', min: 0, max: 300, cutoffs: [{ value: 100, equalGoes: 'upper' }, { value: 200, equalGoes: 'upper' }], differences: ABSOLUTE },
    primaryCutoff: 0,
  },
  tps: {
    ...BASE,
    marker: 'pd-l1',
    antibody: { clone: '22C3' },
    tissue: 'Lung, non-small cell carcinoma, resection',
    guideline: null,
    scale: { kind: 'continuous', measure: 'tps', min: 0, max: 100, cutoffs: [{ value: 1, equalGoes: 'upper' }, { value: 50, equalGoes: 'upper' }], differences: ABSOLUTE },
    primaryCutoff: 1,
  },
};

function plan(scoring: ScoringPlan, over: Partial<AnalysisPlan> = {}): AnalysisPlan {
  return {
    ...draftPlan({
      title: 'Immunostain scores, local check',
      domain: 'pathology',
      intendedUse: 'Score an immunostain on biopsies.',
      population: { description: 'Made-up biopsies', sites: ['site-1'] },
      products: [{ id: 'A', name: 'Product A', version: '1.0' }],
      productUnderTest: 'A',
    }),
    scoring,
    ...over,
  };
}
const withScale = (s: ScoringPlan, patch: Partial<ContinuousScale>): ScoringPlan => ({ ...s, scale: { ...(s.scale as ContinuousScale), ...patch } });

async function results(p: AnalysisPlan, us: readonly EvalUnit[]): Promise<StudyResults> {
  expect(validatePlan(p)).toEqual([]);
  const s = await lockStudy(await createStudy(p, { ...ctx, id: 'study_e2' }), DATA, ctx);
  return computeStudyResults(s, us, ctx);
}

function expectWilson(m: ProportionMeasure, ref: Wil) {
  expect(m.numerator).toBe(ref.x);
  expect(m.denominator).toBe(ref.n);
  if (ref.estimate === null) {
    expect(m.estimate).toBeNull();
    return;
  }
  expect(m.estimate).toBeCloseTo(ref.estimate, 15);
  expect(m.wilson.low).toBeCloseTo(ref.low!, Q);
  expect(m.wilson.high).toBeCloseTo(ref.high!, Q);
}

/**
 * The app's normal quantile agrees with R's qnorm to about 1e-9 (as with SciPy in
 * tests/detection-metrics.test.ts), so what depends on z or a quantile is pinned to 8 digits.
 */
const Q = 8;
/** The same, relative, for what is in the scores' unit (z × SD: H-scores run to 300). */
function near(got: number | null | undefined, want: number, label?: string) {
  expect(got, label).not.toBeNull();
  expect(Math.abs(got! - want), label).toBeLessThanOrEqual(5e-9 * Math.max(1, Math.abs(want)));
}

function expectBa(got: ReturnType<typeof limitsOfAgreement>, ref: Ba) {
  expect(got.n).toBe(ref.n);
  for (const k of ['bias', 'sd'] as const) expect(got[k], k).toBeCloseTo(ref[k], 12);
  for (const k of ['z', 'loaLow', 'loaHigh'] as const) near(got[k], ref[k], k);
  for (const k of ['biasCi', 'loaLowCi', 'loaHighCi'] as const) {
    near(got[k]![0], ref[k][0]!, k);
    near(got[k]![1], ref[k][1]!, k);
  }
}

const SETS = ['ki67', 'hscore', 'tps'] as const;

describe('the continuous-agreement engine against R', () => {
  for (const name of SETS) {
    const ref = REFS[name];
    const pairs = units(name).filter((u) => u.reference.score != null && u.scores['A'] != null);
    const x = pairs.map((u) => u.reference.score!);
    const y = pairs.map((u) => u.scores['A']!);
    it(`${name}: Bland–Altman, absolute and on the log scale, with the t and Bland & Altman (1999) intervals`, () => {
      expect(pairs).toHaveLength(ref.pairs);
      expectBa(limitsOfAgreement(x, y, REFS.alpha, { scale: 'linear' }), ref.linear);
      expectBa(limitsOfAgreement(x, y, REFS.alpha, { scale: 'log', offset: ref.offset }), ref.log);
    });
    it(`${name}: Lin’s CCC with its Fisher-z interval (epiR)`, () => {
      const c = linCccInterval(x, y, REFS.alpha);
      expect(c.estimate).toBeCloseTo(ref.ccc.estimate, 13);
      expect(c.pearson).toBeCloseTo(ref.ccc.pearson, 13);
      expect(c.low).toBeCloseTo(ref.ccc.low, Q);
      expect(c.high).toBeCloseTo(ref.ccc.high, Q);
    });
    it(`${name}: ICC(A,1) with its F-based interval (irr)`, () => {
      const i = iccA1(x, y, REFS.alpha);
      expect(i.estimate).toBeCloseTo(ref.icc.estimate, 12);
      expect(i.f).toBeCloseTo(ref.icc.f, 9);
      expect([i.df1, i.df2]).toEqual([ref.icc.df1, ref.icc.df2]);
      expect(i.low).toBeCloseTo(ref.icc.low, Q);
      expect(i.high).toBeCloseTo(ref.icc.high, Q);
    });
  }
  it('states the ICC’s form', () => {
    expect(ICC_A1_FORM).toMatch(/^ICC\(A,1\): two-way random effects, absolute agreement, single measure/);
  });
});

describe('scored results in the engine: Ki-67, H-score and TPS', () => {
  for (const name of SETS) {
    const ref = REFS[name];
    const sc = SCORING[name].scale as ContinuousScale;
    it(`${name}: agreement at each cut-off, the primary cut-off first, with the Wilson intervals of R`, async () => {
      const r = await results(plan(SCORING[name]), units(name));
      expect(r.products).toEqual([]);
      const p = r.scored!.products[0]!;
      expect(p.cutoffs.map((c) => c.index)).toEqual([SCORING[name].primaryCutoff, 1 - SCORING[name].primaryCutoff]);
      expect(p.cutoffs.map((c) => c.primary)).toEqual([true, false]);
      for (const c of p.cutoffs) {
        const cr = ref.cutoffs[c.index]!;
        expect([c.value, c.equalGoes]).toEqual([cr.value, cr.equalGoes]);
        expect(c.analyses.map((a) => [a.failureRule, a.role])).toEqual([
          ['intention-to-diagnose', 'primary'],
          ['exclude', 'sensitivity-analysis'],
        ]);
        for (const a of c.analyses) {
          const rr = cr.analyses[a.failureRule];
          expect(a.table).toMatchObject({ upperUpper: rr.upperUpper, upperLower: rr.upperLower, lowerUpper: rr.lowerUpper, lowerLower: rr.lowerLower });
          expectWilson(a.sensitivity, rr.sensitivity);
          expectWilson(a.specificity, rr.specificity);
          expectWilson(a.overallAgreement, rr.overallAgreement);
          for (const m of [a.sensitivity, a.specificity, a.overallAgreement]) {
            expect(m.primaryInterval).toBe('cluster-bootstrap');
            expect(m.bootstrap).toMatchObject({ method: 'cluster-bootstrap', resampled: 'patient', B: 2000, seed: 20261227 });
            expect(m.unit).toBe('slide');
          }
        }
      }
      expect(sc.cutoffs).toHaveLength(2);
    });

    it(`${name}: Bland–Altman, CCC and ICC(A,1) on the continuous scale, secondary, failures left out and counted`, async () => {
      const r = await results(plan(SCORING[name]), units(name));
      const c = r.scored!.products[0]!.continuous;
      expect(c.role).toBe('secondary');
      expect(c.n).toBe(ref.pairs);
      expect(c.leftOut).toBe(r.units.withReference - ref.pairs);
      expect(c.bias.estimate).toBeCloseTo(ref.linear.bias, 12);
      expect(c.bias.interval).toMatchObject({ method: 'student-t' });
      near(c.bias.interval!.low, ref.linear.biasCi[0]!);
      expect(c.loaLow.interval).toMatchObject({ method: 'bland-altman-1999' });
      near(c.loaLow.interval!.low, ref.linear.loaLowCi[0]!);
      near(c.loaHigh.interval!.high, ref.linear.loaHighCi[1]!);
      expect(c.ratio).toBeNull();
      expect(c.ccc.estimate).toBeCloseTo(ref.ccc.estimate, 13);
      expect(c.ccc.interval).toMatchObject({ method: 'fisher-z-lin' });
      expect(c.ccc.interval!.low).toBeCloseTo(ref.ccc.low, Q);
      expect(c.icc).toMatchObject({ form: 'A,1', formText: ICC_A1_FORM });
      expect(c.icc.estimate).toBeCloseTo(ref.icc.estimate, 12);
      expect(c.icc.interval).toMatchObject({ method: 'f-mcgraw-wong' });
      expect(c.icc.interval!.low).toBeCloseTo(ref.icc.low, Q);
      expect(c.icc.interval!.high).toBeCloseTo(ref.icc.high, Q);
      for (const s of [c.bias, c.loaLow, c.loaHigh, c.ccc, c.icc]) expect(s.bootstrap).toMatchObject({ method: 'cluster-bootstrap', estimable: true, units: ref.pairs });
      expect(c.differenceUnit).toBe(name === 'hscore' ? 'H-score points' : 'percentage points');
      expect(c.scoreUnit).toBe(name === 'hscore' ? '' : '%');
    });

    it(`${name}: Bland–Altman on the log scale when the plan says so, read back as a ratio`, async () => {
      const r = await results(plan(withScale(SCORING[name], { differences: { kind: 'log', logOffset: ref.offset } })), units(name));
      const c = r.scored!.products[0]!.continuous;
      expect(c.differences).toEqual({ kind: 'log', logOffset: ref.offset });
      expect(c.differenceUnit).toBe(`log of (score + ${ref.offset})`);
      expect(c.bias.estimate).toBeCloseTo(ref.log.bias, 12);
      near(c.loaLow.estimate, ref.log.loaLow);
      near(c.loaHigh.interval!.low, ref.log.loaHighCi[0]!);
      expect(c.ratio!.bias).toBeCloseTo(Math.exp(ref.log.bias), 12);
      // The CCC and the ICC read the scores as they are, on either scale.
      expect(c.ccc.estimate).toBeCloseTo(ref.ccc.estimate, 13);
      expect(c.icc.estimate).toBeCloseTo(ref.icc.estimate, 12);
    });
  }

  it('the plan’s endpoints are read at the primary cut-off, so the verdict follows the plan’s rule only', async () => {
    const r = await results(plan(SCORING.ki67), units('ki67'));
    const at30 = r.scored!.products[0]!.cutoffs[0]!;
    expect(at30.value).toBe(30);
    const [primary, spec] = r.endpoints;
    expect(primary).toMatchObject({ id: 'primary', metric: 'sensitivity', productId: 'A', primary: true });
    expect(primary!.analyses.map((a) => a.measure)).toEqual(at30.analyses.map((a: CutoffAnalysis) => a.sensitivity));
    expect(spec!.analyses.map((a) => a.measure)).toEqual(at30.analyses.map((a: CutoffAnalysis) => a.specificity));
    // Units: positive and negative are the reference's sides of the primary cut-off.
    expect(r.units).toEqual({ total: 21, noReference: 1, withReference: 20, positive: 9, negative: 11, clusters: 14, severalUnitsPerCluster: true });
    expect(r.vendorPairs).toEqual([]);
    expect(r.detection).toBeNull();
    expect('subgroup' in r).toBe(false);
    // An AUC endpoint on a scored plan cannot be locked (below); the engine's own guard still says why.
    const auc = scoredResults(plan(SCORING.ki67, { endpoints: { primary: { id: 'primary', metric: 'auc', productId: 'A', target: 0.8 }, secondary: [] } }), units('ki67'));
    expect(auc.endpoints[0]!.analyses[0]!.measure).toEqual({ kind: 'not-computed', metric: 'auc', reason: 'Not computed: a scored endpoint gives sensitivity and specificity at its primary cut-off.' });
  });

  it('a slide with no product score is on the wrong side under intention-to-diagnose, left out under exclusion', async () => {
    const r = await results(plan(SCORING.ki67), units('ki67'));
    const [itd, ex] = r.scored!.products[0]!.cutoffs[0]!.analyses;
    // S20: reference 3 %, no product score: below 30 % by the reference, counted at or above by the product.
    expect(itd!.table).toMatchObject({ failedUpper: 0, failedLower: 1, units: 20 });
    expect(ex!.table).toMatchObject({ failedUpper: 0, failedLower: 0, units: 19 });
    expect(r.scored!.products[0]!.failures).toBe(1);
  });

  it('a score equal to a cut-off is on the side the plan says (equalGoes)', async () => {
    // S03 has reference 5 % (5 % or less: lower), S11 has 30 % (30 % or more: upper).
    const r = await results(plan(SCORING.ki67), units('ki67').filter((u) => ['S03', 'S11'].includes(u.unitId)));
    const [at30, at5] = r.scored!.products[0]!.cutoffs;
    expect(at5!.analyses[0]!.table).toMatchObject({ lowerLower: 1, upperUpper: 1 });
    expect(at30!.analyses[0]!.table).toMatchObject({ lowerLower: 1, upperUpper: 1 });
    expect([at30!.upper, at30!.lower, at5!.upper, at5!.lower]).toEqual(['30% or more', 'below 30%', 'above 5%', '5% or less']);
  });

  it('shuffled slides give identical results, to the last digit; another seed moves the bootstrap bounds only', async () => {
    const a = await results(plan(SCORING.tps), units('tps'));
    const shuffled = [...units('tps')].reverse();
    const b = await results(plan(SCORING.tps), shuffled);
    expect(b).toStrictEqual(a);
    expect(await resultsDigest(b)).toBe(await resultsDigest(a));
    const c = await results(plan(SCORING.tps, { bootstrap: { resamples: 2000, seed: 7, cluster: 'patient' } }), units('tps'));
    const pa = a.scored!.products[0]!;
    const pc = c.scored!.products[0]!;
    expect(pc.continuous.icc.estimate).toBe(pa.continuous.icc.estimate);
    expect(pc.cutoffs[0]!.analyses[0]!.sensitivity.estimate).toBe(pa.cutoffs[0]!.analyses[0]!.sensitivity.estimate);
    expect(pc.continuous.icc.bootstrap.seed).toBe(7);
  });

  it('single slides resampled when the plan says so, and the interval note says which interval is first', async () => {
    const r = await results(plan(SCORING.hscore, { bootstrap: { resamples: 500, seed: 3, cluster: 'unit' } }), units('hscore'));
    const m = r.scored!.products[0]!.cutoffs[0]!.analyses[0]!.overallAgreement;
    expect(m.bootstrap).toMatchObject({ resampled: 'unit', clusters: 14, B: 500 });
    expect(m.primaryInterval).toBe('cluster-bootstrap');
    expect(r.intervalNote).toBe('The cut-off agreement shows the slide bootstrap interval first (the plan resamples single slides) and the Wilson interval beside it.');
  });

  it('too few slides: not estimable, with the reason, never 0', async () => {
    const r = await results(plan(SCORING.ki67), units('ki67').filter((u) => u.unitId === 'S13'));
    const c = r.scored!.products[0]!.continuous;
    expect(c.n).toBe(1);
    expect(c.sd).toBeNull();
    expect(c.bias.interval).toBeNull();
    expect(c.icc.estimate).toBeNull();
    expect(c.icc.reason).toBe('The ICC needs at least 2 slides with both scores.');
    expect(c.reason).toBe('Not estimable: agreement on the continuous scale needs at least 2 slides with both scores.');
    const spec = r.scored!.products[0]!.cutoffs[0]!.analyses[0]!.specificity;
    expect(spec.estimate).toBeNull();
    expect(spec.reason).toBe('Not estimable: no slides below 30% by the reference.');
  });

  it('the engine keeps its own guards for a plan that reaches it unvalidated, and refuses an off-scale score', async () => {
    // A valid plan cannot carry these (see the lock refusals below); the engine still refuses them with the reason.
    const two = { products: [{ id: 'A', name: 'Product A', version: '1.0' }, { id: 'B', name: 'Product B', version: '1.0' }] };
    expect(() => scoredResults(plan(SCORING.ki67, { ...two, vendorPairs: [{ a: 'A', b: 'B', tests: ['mcnemar-exact'] }] }), units('ki67'))).toThrow(
      new ScoredInputError('Vendor pairs are not computed for a scored endpoint yet. Amend the plan to leave them out.'),
    );
    expect(() => scoredResults(plan(SCORING.ki67, { aggregation: { to: 'patient', rule: 'max' } }), units('ki67'))).toThrow(
      'Combining slides into cases or patients is not computed for a scored endpoint yet. Amend the plan to count slides.',
    );
    const off = units('ki67').map((u) => (u.unitId === 'S01' ? { ...u, scores: { A: 140 } } : u));
    await expect(results(plan(SCORING.ki67), off)).rejects.toThrow(new ResultsInputError('A product score is not a number on the plan’s scale.'));
    expect(ORDINAL_NOT_COMPUTED).toMatch(/ordinal/);
  });
});

describe('the plan field: how the Bland–Altman differences are taken', () => {
  it('absolute has no offset; the log needs an offset above 0; both are in words on the plan form', () => {
    const k = SCORING.ki67;
    expect(validatePlan(plan(withScale(k, { differences: { kind: 'log', logOffset: null } })))).toContain(
      'scoring.scale.differences: a log scale needs a logOffset above 0, because a score can be 0',
    );
    expect(validatePlan(plan(withScale(k, { differences: { kind: 'log', logOffset: 0 } })))).toContain(
      'scoring.scale.differences: a log scale needs a logOffset above 0, because a score can be 0',
    );
    expect(validatePlan(plan(withScale(k, { differences: { kind: 'absolute', logOffset: 1 } })))).toContain(
      'scoring.scale.differences: absolute differences have no logOffset; set it to null',
    );
    const missing = { ...k, scale: { ...(k.scale as ContinuousScale), differences: undefined } } as unknown as ScoringPlan;
    expect(validatePlan(plan(missing))).toContain('scoring.scale.differences is missing (use null when it does not apply)');
    expect(scoringWords(k).find((w) => w.label === 'Bland–Altman differences')!.text).toBe('Product − reference, in percentage points');
    expect(scoringWords(SCORING.hscore).find((w) => w.label === 'Bland–Altman differences')!.text).toBe('Product − reference, in H-score points');
    expect(scoringWords(withScale(k, { differences: { kind: 'log', logOffset: 0.5 } })).find((w) => w.label === 'Bland–Altman differences')!.text).toBe(
      'log(score + 0.5), product − reference, read back as a ratio',
    );
  });
  it('changing it after the lock changes the plan hash', async () => {
    const a = await planSha256(plan(SCORING.ki67));
    const b = await planSha256(plan(withScale(SCORING.ki67, { differences: { kind: 'log', logOffset: 0.5 } })));
    expect(b).not.toBe(a);
  });
});

describe('a scored plan that could not produce its results cannot be locked', () => {
  // E2 computes a continuous scale per slide, sensitivity or specificity at the primary cut-off. Anything
  // else on a scored plan would lock and then be refused at results time, so the plan refuses it first.
  const two = { products: [{ id: 'A', name: 'Product A', version: '1.0' }, { id: 'B', name: 'Product B', version: '1.0' }] };
  const ordinal: ScoringPlan = { ...BASE, marker: 'her2', antibody: { clone: '4B5' }, guideline: { id: 'asco-cap-her2', year: 2018 }, scale: { kind: 'ordinal', levels: ['0', '1+', '2+', '3+'], cutoffs: ['1+'] }, primaryCutoff: 0 };
  const REFUSALS: [string, AnalysisPlan, string][] = [
    ['slides combined into patients', plan(SCORING.ki67, { aggregation: { to: 'patient', rule: 'max' } }), 'aggregation: combining slides into cases or patients is for yes/no endpoints at a threshold; set it to null for a scored endpoint'],
    ['slides combined into cases', plan(SCORING.ki67, { aggregation: { to: 'case', rule: 'mean' } }), 'aggregation: combining slides into cases or patients is for yes/no endpoints at a threshold; set it to null for a scored endpoint'],
    [
      'a vendor pair',
      plan(SCORING.ki67, { ...two, vendorPairs: [{ a: 'A', b: 'B', tests: ['mcnemar-exact'] }] }),
      'vendorPairs: paired tests are for yes/no endpoints at a threshold; leave them out for a scored endpoint',
    ],
    [
      'a subgroup',
      plan(SCORING.ki67, { subgroup: { field: 'site', groupA: 'site-1', groupB: 'site-2', metric: 'sensitivity', productId: 'A', margin: 0.1, verdictRule: 'newcombe-lower-above-minus-margin', interval: 'newcombe-independent', minN: 5 } }),
      'subgroup: the pre-specified subgroup comparison is for yes/no endpoints at a threshold; set it to null for a scored endpoint',
    ],
    [
      'a site case-mix standardisation (S5)',
      plan(SCORING.ki67, {
        caseMix: { siteField: 'site', strata: ['specimen'], standard: 'pooled', standardSite: null, metric: 'sensitivity', productId: 'A', method: 'direct-standardisation', interval: 'cluster-bootstrap', comparison: null, crossCheck: 'none' },
      }),
      'caseMix: the site case-mix standardisation is for yes/no endpoints at a threshold; set it to null for a scored endpoint',
    ],
    [
      'an AUC endpoint',
      plan(SCORING.ki67, { endpoints: { primary: { id: 'primary', metric: 'sensitivity', productId: 'A', target: null }, secondary: [{ id: 'auc', metric: 'auc', productId: 'A', target: null }] } }),
      'endpoints: auc is for yes/no endpoints at a threshold; use sensitivity or specificity for a scored endpoint',
    ],
    ['an ordinal scale', plan(ordinal), 'scoring.scale: results on an ordinal scale (weighted kappa) come in a later version; use a continuous scale for now'],
  ];
  for (const [name, p, message] of REFUSALS) {
    it(`refuses ${name}, in the plan and in the lock checklist, and the lock refuses it`, async () => {
      expect(validatePlan(p)).toContain(message);
      expect(preLockChecklist({ plan: p, dataBlocking: [], hasData: true })).toContain(message);
      await expect(lockStudy(await createStudy(p, { ...ctx, id: 'study_e2_refused' }), DATA, ctx)).rejects.toThrow(message);
    });
  }
  it('a continuous plan per slide with sensitivity and specificity at the cut-off is accepted, and a yes/no plan is not touched', () => {
    for (const s of SETS) expect(validatePlan(plan(SCORING[s]))).toEqual([]);
    const yesNo = plan(SCORING.ki67, {
      ...two,
      thresholds: [
        { productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' },
        { productId: 'B', threshold: 0.5, positiveWhen: 'score>=threshold' },
      ],
      vendorPairs: [{ a: 'A', b: 'B', tests: ['mcnemar-exact'] }],
      aggregation: { to: 'patient', rule: 'max' },
    });
    delete yesNo.scoring;
    expect(validatePlan(yesNo)).toEqual([]);
  });
});
