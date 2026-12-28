/**
 * Pathology detection metrics of a locked-plan study (#258 slice H1;
 * sprint-patho-eval §4.3 to §4.5, strict review T5): false positives per
 * slide and per mm² of analysed tissue, the FROC curve at the plan's rates,
 * and count agreement (Bland-Altman and Lin's CCC).
 *
 * External references: tests/fixtures/detection-metrics/refs.json, written by
 * `python3 -I scripts/stats_refs_h1.py` (NumPy 2.5.3, SciPy 1.18.1) from
 * tests/fixtures/detection-metrics/units.json, a made-up table of point
 * findings on 22 slides of 12 patients (pure math, no images). Per statistic:
 * - matching: a greedy-by-score port with the plan's µm distance on 0.5 × 0.25 µm pixels;
 * - tissue area: mask pixels × (mppX × downsample) × (mppY × downsample) × 10⁻⁶ mm²;
 * - Garwood: `scipy.stats.chi2.ppf` (and the four pins of sprint-patho-eval §4.3);
 * - FROC: counts at every distinct score, the upper envelope, `numpy.interp` (linear reader);
 * - Bland-Altman: NumPy mean and SD (ddof 1), `scipy.stats.norm.ppf`, `scipy.stats.t.ppf`, the
 *   limits' interval of Bland & Altman (1999);
 * - Lin's CCC (1/n moments) and its Fisher-z interval with Lin's standard error (Lin 1989, 2000);
 * - patient-cluster bootstrap: an independent Python port (mulberry32, patients in sorted order).
 * The hand-computed cases (CAMELYON16-style FROC, CCC 1 and 0.8, no detections, no reference, all
 * false positives, duplicates) are worked out in the comments next to them.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { limitsOfAgreement, linCcc, linCccInterval } from '../src/lib/agreement/continuous';
import type { Finding } from '../src/lib/geometry/types';
import { maskAreaMm2 } from '../src/lib/pathology/mpp-source';
import { camelyon16Froc } from '../src/lib/plan/detection-presets';
import { buildDataFingerprint, type DataFingerprint, type FileFingerprint } from '../src/lib/plan/fingerprint';
import { classifyChange, planSha256 } from '../src/lib/plan/lock';
import { draftPlan, validatePlan, type AnalysisPlan, type DetectionPlan } from '../src/lib/plan/plan';
import { createStudy, lockStudy, type StudyContext } from '../src/lib/plan/study';
import type { CountAgreement, DetectionAnalysis, DetectionRate, FrocResult } from '../src/lib/results/detection';
import { computeStudyResults, ResultsInputError, resultsDigest, type StudyResults } from '../src/lib/results/engine';
import { frocEnvelope, readFroc } from '../src/lib/stats/froc';
import { mulberry32 } from '../src/lib/stats/paired-tests';
import { garwoodInterval } from '../src/lib/stats/poisson';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';
import type { EvalUnit } from '../src/lib/study/eval-unit';

const FIX = join(__dirname, 'fixtures', 'detection-metrics');
const UNITS = JSON.parse(readFileSync(join(FIX, 'units.json'), 'utf8')) as EvalUnit[];
type Boot = { low: number; high: number; valid: number; degenerate: number; clusters: number };
type Ba = { n: number; bias: number; sd: number; z: number; loaLow: number; loaHigh: number; biasCi: [number, number]; loaLowCi: [number, number]; loaHighCi: [number, number] };
type FrocRef = { sensitivities: number[]; score: number; points: [number, number][]; regions: number; boot?: Boot };
interface AnalysisRef {
  slides: number;
  clusters: number;
  tp: number;
  fp: number;
  fn: number;
  duplicates: number;
  absorbed: number;
  areaMm2: number;
  findingSensitivity: { estimate: number; boot: Boot };
  fpPerSlide: { estimate: number; boot: Boot };
  fpPerArea: { estimate: number; median: number; boot: Boot; garwood: { k: number; lowRate: number; highRate: number } };
  frocPerSlideLinear: FrocRef & { boot: Boot };
  frocPerSlideStep: FrocRef;
  frocPerAreaLinear: FrocRef & { boot: Boot };
  counts: {
    reference: number[];
    product: number[];
    linear: Ba & { boot: Record<'bias' | 'loaLow' | 'loaHigh', Boot> };
    log: Ba;
    ccc: { ccc: number; pearson: number; zLow: number; zHigh: number; boot: Boot };
  };
}
const REFS = JSON.parse(readFileSync(join(FIX, 'refs.json'), 'utf8')) as {
  alpha: number;
  resamples: number;
  seed: number;
  rates: number[];
  areaPerMm2: number;
  analyses: Record<'intention-to-diagnose' | 'exclude', AnalysisRef>;
  garwood: { k: number; low: number; high: number }[];
  cccHand: { same: number; plusOne: number };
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
const DATA: DataFingerprint = buildDataFingerprint([file('cases', 'a'), file('reference', 'b'), file('output', 'c', 'A')]);

const DETECTION: DetectionPlan = {
  tissue: { source: 'tissue-model', modelSha256: h('b'), modelThreshold: 0.5 },
  areaMm2: REFS.areaPerMm2,
  froc: { fpAxis: 'per-slide', rates: REFS.rates, reader: 'linear' },
  counts: { scale: 'linear', normalise: 'count' },
};

function plan(over: Partial<AnalysisPlan> = {}): AnalysisPlan {
  const p = draftPlan({
    title: 'Mitosis detection, 2026 cohort',
    domain: 'pathology',
    intendedUse: 'Mark mitotic figures on H&E slides for the pathologist to review.',
    population: { description: 'Consecutive resections', sites: ['site-1'] },
    products: [{ id: 'A', name: 'Product A', version: '1' }],
    productUnderTest: 'A',
  });
  return {
    ...p,
    thresholds: [{ productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' }],
    matching: {
      criterion: 'centre-distance',
      threshold: 10,
      unit: 'um',
      assignment: 'greedy-score',
      tieBreak: 'score-desc-then-iou-desc-then-id',
      duplicates: 'ignore',
      mpp: { x: 0.5, y: 0.25, source: 'file' },
      ignoreLabels: ['uncertain'],
      region: 'whole-image',
      unitFromFindings: null,
    },
    detection: DETECTION,
    bootstrap: { resamples: REFS.resamples, seed: REFS.seed, cluster: 'patient' },
    alpha: REFS.alpha,
    ...over,
  };
}

async function results(units: readonly EvalUnit[] = UNITS, p: AnalysisPlan = plan()): Promise<StudyResults> {
  const s = await lockStudy(await createStudy(p, { ...ctx, id: 'study_h1' }), DATA, ctx);
  return computeStudyResults(s, units, ctx);
}
async function analysis(units: readonly EvalUnit[] = UNITS, p: AnalysisPlan = plan(), i = 0): Promise<DetectionAnalysis> {
  const r = await results(units, p);
  expect(r.detection).not.toBeNull();
  return r.detection!.products[0]!.analyses[i]!;
}

function shuffled<T>(xs: readonly T[], seed: number): T[] {
  const rng = mulberry32(seed);
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

function expectBoot(m: { bootstrap: DetectionRate['bootstrap'] }, b: Boot, digits = 12) {
  expect(m.bootstrap.method).toBe('cluster-bootstrap');
  expect(m.bootstrap.resampled).toBe('patient');
  expect(m.bootstrap.B).toBe(REFS.resamples);
  expect(m.bootstrap.seed).toBe(REFS.seed);
  expect(m.bootstrap.clusters).toBe(b.clusters);
  expect(m.bootstrap.validDraws).toBe(b.valid);
  expect(m.bootstrap.degenerateDraws).toBe(b.degenerate);
  expect(m.bootstrap.low).toBeCloseTo(b.low, digits);
  expect(m.bootstrap.high).toBeCloseTo(b.high, digits);
}

// ---------------------------------------------------------------------------
// The building blocks
// ---------------------------------------------------------------------------

describe('tissue area from the slide’s mpp (sprint-patho-eval §4.3)', () => {
  it('pixels that are not square are measured as they are: 1000 mask pixels at 0.5 × 0.25 µm, 16× down, are 0.032 mm²', () => {
    // 1000 × (0.5 × 16) × (0.25 × 16) µm² = 1000 × 8 × 4 = 32 000 µm² = 0.032 mm².
    expect(maskAreaMm2(1000, { x: 0.5, y: 0.25 }, { x: 16, y: 16 })).toBeCloseTo(0.032, 15);
    // One mean mpp (0.375 µm) would give 1000 × 6 × 6 = 36 000 µm²: 12.5 % too much.
    expect(maskAreaMm2(1000, { x: 0.375, y: 0.375 }, { x: 16, y: 16 })).toBeCloseTo(0.036, 15);
    expect(maskAreaMm2(250_000, { x: 0.25, y: 0.25 })).toBeCloseTo(0.015625, 15);
    expect(maskAreaMm2(1000, { x: 0, y: 0.25 })).toBeNaN();
    expect(maskAreaMm2(-1, { x: 0.5, y: 0.25 })).toBeNaN();
  });
});

describe('Garwood exact Poisson interval (sprint-patho-eval §4.3)', () => {
  it('matches the four pins of the report and scipy.stats.chi2.ppf', () => {
    const pins: [number, number, number][] = [
      [0, 0, 3.6889],
      [1, 0.0253, 5.5716],
      [10, 4.7954, 18.3904],
      [37, 26.0514, 50.9996],
    ];
    for (const [k, lo, hi] of pins) {
      const g = garwoodInterval(k, 0.05);
      expect(g.low).toBeCloseTo(lo, 4);
      expect(g.high).toBeCloseTo(hi, 4);
    }
    for (const r of REFS.garwood) {
      const g = garwoodInterval(r.k, 0.05);
      expect(g.low).toBeCloseTo(r.low, 9);
      expect(g.high).toBeCloseTo(r.high, 9);
    }
    // 10 false positives in 2.5 mm²: 4.0 per mm² (1.918 to 7.356), the report's worked example.
    const g = garwoodInterval(10);
    expect(g.low / 2.5).toBeCloseTo(1.918, 3);
    expect(g.high / 2.5).toBeCloseTo(7.356, 3);
  });
});

describe('FROC readers (sprint-patho-eval §4.4)', () => {
  // The report's fixture as events: true positives at 0.9 (R1) and 0.4 (R2) of 2 regions, false
  // positives at 0.85 and 0.6, on 3 slides. Thresholds 0.9, 0.85, 0.6, 0.4 give (FP/slide, Se):
  // (0, 0.5), (1/3, 0.5), (2/3, 0.5), (2/3, 1). The upper envelope keeps the best Se at each FP count:
  // (0, 0.5), (1/3, 0.5), (2/3, 1).
  const events = [
    { score: 0.9, truePositive: true },
    { score: 0.85, truePositive: false },
    { score: 0.6, truePositive: false },
    { score: 0.4, truePositive: true },
  ];
  const rates = [0.25, 0.5, 1, 2, 4, 8];
  it('the curve is the upper envelope of the operating points', () => {
    const pts = frocEnvelope(shuffled(events, 3), 2, 3)!;
    expect(pts.map((p) => [p.fp, p.sensitivity])).toEqual([
      [0, 0.5],
      [1 / 3, 0.5],
      [2 / 3, 1],
    ]);
  });
  it('step reader: [0.5, 0.5, 1, 1, 1, 1], score 0.833333; linear (np.interp): [0.5, 0.75, 1, 1, 1, 1], score 0.875', () => {
    const pts = frocEnvelope(events, 2, 3)!;
    const step = readFroc(pts, rates, 'step');
    expect(step).toEqual([0.5, 0.5, 1, 1, 1, 1]);
    expect(step.reduce((a, b) => a + b, 0) / 6).toBeCloseTo(0.833333, 6);
    const lin = readFroc(pts, rates, 'linear');
    expect(lin[0]).toBe(0.5);
    expect(lin[1]).toBeCloseTo(0.75, 15);
    expect(lin.slice(2)).toEqual([1, 1, 1, 1]);
    expect(lin.reduce((a, b) => a + b, 0) / 6).toBeCloseTo(0.875, 15);
  });
  it('equal scores enter together; no region gives no curve; no detections give Se 0 everywhere', () => {
    // A true and a false positive both at 0.7: one operating point (1 FP, 1 TP), no point (0 FP, 1 TP).
    const tied = frocEnvelope(
      [
        { score: 0.7, truePositive: true },
        { score: 0.7, truePositive: false },
      ],
      1,
      1
    )!;
    expect(tied.map((p) => [p.fp, p.sensitivity])).toEqual([
      [0, 0],
      [1, 1],
    ]);
    expect(frocEnvelope(events, 0, 3)).toBeNull();
    const none = frocEnvelope([], 4, 2)!;
    expect(none).toEqual([{ fp: 0, sensitivity: 0 }]);
    expect(readFroc(none, rates, 'linear')).toEqual([0, 0, 0, 0, 0, 0]);
    expect(readFroc(none, rates, 'step')).toEqual([0, 0, 0, 0, 0, 0]);
  });
});

describe('count agreement (sprint-patho-eval §4.5)', () => {
  it('Lin’s CCC: y = x gives 1; y = x + 1 gives 4/5 = 0.8 (s² = 2, s_xy = 2, (x̄ − ȳ)² = 1), the bias penalty', () => {
    expect(linCcc([1, 2, 3, 4, 5], [1, 2, 3, 4, 5])).toBe(1);
    expect(linCcc([1, 2, 3, 4, 5], [2, 3, 4, 5, 6])).toBeCloseTo(0.8, 15);
    expect(REFS.cccHand).toEqual({ same: 1, plusOne: expect.closeTo(0.8, 15) });
    // Both constant and equal: undefined (0/0), never 1.
    expect(linCcc([3, 3, 3], [3, 3, 3])).toBeNaN();
    // A perfect match has no Fisher-z interval (atanh(1) is infinite).
    const perfect = linCccInterval([1, 2, 3, 4, 5], [1, 2, 3, 4, 5], 0.05);
    expect(perfect.estimate).toBe(1);
    expect(perfect.low).toBeNaN();
  });
  it('Bland-Altman bias and limits with their intervals, and the CCC interval, against NumPy and SciPy', () => {
    const r = REFS.analyses['intention-to-diagnose'].counts;
    for (const scale of ['linear', 'log'] as const) {
      const ref = r[scale];
      const ba = limitsOfAgreement(r.reference, r.product, 0.05, scale === 'log' ? { scale: 'log', offset: 0.5 } : { scale: 'linear' });
      expect(ba.n).toBe(ref.n);
      expect(ba.bias).toBeCloseTo(ref.bias, 13);
      expect(ba.sd).toBeCloseTo(ref.sd, 13);
      // The app's normal quantile agrees with scipy.stats.norm.ppf to about 1e-9.
      expect(ba.z).toBeCloseTo(ref.z, 8);
      expect(ba.loaLow).toBeCloseTo(ref.loaLow, 8);
      expect(ba.loaHigh).toBeCloseTo(ref.loaHigh, 8);
      expect(ba.biasCi![0]).toBeCloseTo(ref.biasCi[0], 8);
      expect(ba.biasCi![1]).toBeCloseTo(ref.biasCi[1], 8);
      expect(ba.loaLowCi![0]).toBeCloseTo(ref.loaLowCi[0], 8);
      expect(ba.loaLowCi![1]).toBeCloseTo(ref.loaLowCi[1], 8);
      expect(ba.loaHighCi![0]).toBeCloseTo(ref.loaHighCi[0], 8);
      expect(ba.loaHighCi![1]).toBeCloseTo(ref.loaHighCi[1], 8);
    }
    const c = linCccInterval(r.reference, r.product, 0.05);
    expect(c.estimate).toBeCloseTo(r.ccc.ccc, 14);
    expect(c.pearson).toBeCloseTo(r.ccc.pearson, 14);
    expect(c.low).toBeCloseTo(r.ccc.zLow, 8);
    expect(c.high).toBeCloseTo(r.ccc.zHigh, 8);
  });
  it('n < 3: no interval for the limits or the CCC; n < 2: no limits', () => {
    const two = limitsOfAgreement([1, 4], [2, 4], 0.05, { scale: 'linear' });
    expect(two.bias).toBe(0.5);
    expect(two.loaLowCi).toBeNull();
    expect(two.biasCi).not.toBeNull();
    expect(linCccInterval([1, 4], [2, 4], 0.05).low).toBeNaN();
    const one = limitsOfAgreement([1], [2], 0.05, { scale: 'linear' });
    expect(one.bias).toBe(1);
    expect(one.sd).toBeNaN();
    expect(one.biasCi).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// In the results engine, against the Python references
// ---------------------------------------------------------------------------

describe('false positives per slide and per mm² of tissue, finding sensitivity (§4.3)', () => {
  for (const [i, rule] of [
    [0, 'intention-to-diagnose'],
    [1, 'exclude'],
  ] as const) {
    it(`${rule}: counts, estimates, Garwood and the patient-cluster bootstrap`, async () => {
      const ref = REFS.analyses[rule];
      const a = await analysis(UNITS, plan(), i);
      expect(a.failureRule).toBe(rule);
      expect(a.role).toBe(i === 0 ? 'primary' : 'sensitivity-analysis');
      expect(a.slides).toBe(ref.slides);
      expect(a.clusters).toBe(ref.clusters);
      expect(a.totals).toMatchObject({ tp: ref.tp, fp: ref.fp, fn: ref.fn, duplicates: ref.duplicates, absorbed: ref.absorbed, referenceObjects: ref.tp + ref.fn });
      expect(a.tissueAreaMm2).toBeCloseTo(ref.areaMm2, 12);

      const se = a.findingSensitivity;
      expect(se).toMatchObject({ numerator: ref.tp, denominator: ref.tp + ref.fn, n: ref.slides, unit: 'proportion of reference objects' });
      expect(se.estimate).toBeCloseTo(ref.findingSensitivity.estimate, 15);
      expectBoot(se, ref.findingSensitivity.boot);

      const ps = a.falsePositivesPerSlide;
      expect(ps).toMatchObject({ numerator: ref.fp, denominator: ref.slides, unit: 'false positives per slide' });
      expect(ps.estimate).toBeCloseTo(ref.fpPerSlide.estimate, 15);
      expectBoot(ps, ref.fpPerSlide.boot);

      const pa = a.falsePositivesPerArea!;
      expect(pa.unit).toBe('false positives per 2 mm² of tissue');
      expect(pa.numerator).toBe(ref.fp);
      expect(pa.denominator).toBeCloseTo(ref.areaMm2, 12);
      expect(pa.denominatorLabel).toBe('mm² of tissue (tissue model bbbbbbbbbbbb…, threshold 0.5)');
      expect(pa.estimate).toBeCloseTo(ref.fpPerArea.estimate, 14);
      expect(pa.perSlideMedian).toBeCloseTo(ref.fpPerArea.median, 14);
      expectBoot(pa, ref.fpPerArea.boot);
      expect(pa.poisson).toMatchObject({ method: 'garwood-exact-poisson' });
      expect(pa.poisson!.low).toBeCloseTo(ref.fpPerArea.garwood.lowRate, 9);
      expect(pa.poisson!.high).toBeCloseTo(ref.fpPerArea.garwood.highRate, 9);
      expect(pa.primaryInterval).toBe('cluster-bootstrap');
    });
  }
  it('false positives per area are not given without a locked tissue source, and per slide always are (T5)', async () => {
    const p = plan({ detection: { ...DETECTION, tissue: { source: 'none', modelSha256: null, modelThreshold: null } } });
    const a = await analysis(
      UNITS.map(({ tissue: _t, ...u }) => u),
      p
    );
    expect(a.falsePositivesPerArea).toBeNull();
    expect(a.tissueAreaMm2).toBeNull();
    expect(a.falsePositivesPerSlide.estimate).toBeCloseTo(REFS.analyses['intention-to-diagnose'].fpPerSlide.estimate, 15);
  });
  it('a mask made by another tissue model, or at another threshold, is refused (T5: the denominator is locked)', async () => {
    const other = UNITS.map((u, i) => (i === 3 ? { ...u, tissue: { ...u.tissue!, sha256: h('9') } } : u));
    await expect(results(other)).rejects.toThrow(ResultsInputError);
    await expect(results(other)).rejects.toThrow(/tissue model the plan locks/);
    const thr = UNITS.map((u, i) => (i === 3 ? { ...u, tissue: { ...u.tissue!, threshold: 0.4 } } : u));
    await expect(results(thr)).rejects.toThrow(/tissue model the plan locks/);
    const missing = UNITS.map(({ tissue, ...u }, i) => (i === 3 ? u : { ...u, tissue }));
    await expect(results(missing)).rejects.toThrow(/has no tissue area/);
    const annotation = UNITS.map((u, i) => (i === 3 ? { ...u, tissue: { ...u.tissue!, source: 'reference-annotation' as const } } : u));
    await expect(results(annotation)).rejects.toThrow(/tissue model the plan locks/);
  });
});

describe('FROC at the plan’s rates (§4.4)', () => {
  it('per slide, linear reader: points, sensitivities, score and the bootstrap of the score', async () => {
    const ref = REFS.analyses['intention-to-diagnose'].frocPerSlideLinear;
    const f = (await analysis()).froc!;
    expect(f).toMatchObject({ kind: 'froc', fpAxis: 'per-slide', reader: 'linear', fpUnit: 'false positives per slide', regions: ref.regions, n: 21, clusters: 12 });
    expect(f.rates).toEqual(REFS.rates);
    expect(f.points.length).toBe(ref.points.length);
    f.points.forEach((p, i) => {
      expect(p.fp).toBeCloseTo(ref.points[i]![0], 15);
      expect(p.sensitivity).toBeCloseTo(ref.points[i]![1], 15);
    });
    f.sensitivities!.forEach((s, i) => expect(s).toBeCloseTo(ref.sensitivities[i]!, 14));
    expect(f.score).toBeCloseTo(ref.score, 14);
    expectBoot(f, ref.boot);
  });
  it('per slide, step reader', async () => {
    const ref = REFS.analyses['intention-to-diagnose'].frocPerSlideStep;
    const f = (await analysis(UNITS, plan({ detection: { ...DETECTION, froc: { ...DETECTION.froc!, reader: 'step' } } }))).froc!;
    f.sensitivities!.forEach((s, i) => expect(s).toBeCloseTo(ref.sensitivities[i]!, 14));
    expect(f.score).toBeCloseTo(ref.score, 14);
  });
  it('per 2 mm² of tissue, linear reader, with the bootstrap', async () => {
    for (const rule of ['intention-to-diagnose', 'exclude'] as const) {
      const ref = REFS.analyses[rule].frocPerAreaLinear;
      const f = (await analysis(UNITS, plan({ detection: { ...DETECTION, froc: { ...DETECTION.froc!, fpAxis: 'per-area' } } }), rule === 'exclude' ? 1 : 0)).froc!;
      expect(f.fpUnit).toBe('false positives per 2 mm² of tissue');
      f.sensitivities!.forEach((s, i) => expect(s).toBeCloseTo(ref.sensitivities[i]!, 13));
      expect(f.score).toBeCloseTo(ref.score, 13);
      expectBoot(f, ref.boot);
    }
  });
  it('the CAMELYON16 preset on the report’s fixture: duplicates and ITC hits change nothing; step 0.833333, linear 0.875', async () => {
    // Three slides: s1 has tumour regions R1, R2 and an ITC region R3; s2 and s3 are normal. Detections: s1 at R1
    // (0.9) and R1 (0.8, a duplicate), R3 (0.7, an ITC), outside (0.6), R2 (0.4); s2 outside (0.85); s3 none.
    const preset = camelyon16Froc({ x: 0.25, y: 0.25, source: 'file' });
    const p = plan({ matching: preset.matching, detection: { ...preset.detection, tissue: DETECTION.tissue, areaMm2: 1 } });
    expect(validatePlan(p)).toEqual([]);
    const img = (slideKey: string) => ({ kind: 'slide-level0' as const, slideKey, dims: [100000, 100000] as const, mppX: 0.25, mppY: 0.25, mppSource: 'file' as const, reader: 'tamias' as const });
    const square = (x: number, s: number) => ({ kind: 'polygon' as const, rings: [new Float32Array([x, x, x + s, x, x + s, x + s, x, x + s])] });
    let n = 0;
    const f = (slide: string, shape: Finding['shape'], product: string, score?: number, label?: string): Finding => ({
      id: `${slide}-${n++}`,
      image: img(slide),
      shape,
      product,
      version: '1',
      source: { format: 'tamias-json', fileSha256: h('e'), index: n },
      ...(score === undefined ? {} : { score }),
      ...(label === undefined ? {} : { label }),
    });
    const pt = (x: number, y: number) => ({ kind: 'point' as const, x, y });
    const tissue = { maskPixels: 1_000_000, mpp: { x: 0.25, y: 0.25, source: 'file' as const }, downsample: { x: 4, y: 4 }, source: 'tissue-model' as const, sha256: h('b'), threshold: 0.5 };
    const unit = (id: string, refs: Finding[], preds: Finding[]): EvalUnit => ({
      unitId: id,
      clusterId: `patient-${id}`,
      level: 'slide',
      strata: {},
      reference: { positive: refs.some((r) => r.label !== 'itc'), findings: refs },
      scores: { A: preds.length ? Math.max(...preds.map((x) => x.score!)) : 0 },
      findings: { A: preds },
      tissue,
    });
    const units = [
      unit(
        's1',
        [f('s1', square(1000, 1000), 'reference'), f('s1', square(10000, 1000), 'reference'), f('s1', square(20000, 100), 'reference', undefined, 'itc')],
        [f('s1', pt(1500, 1500), 'A', 0.9), f('s1', pt(1600, 1600), 'A', 0.8), f('s1', pt(20050, 20050), 'A', 0.7), f('s1', pt(40000, 40000), 'A', 0.6), f('s1', pt(10500, 10500), 'A', 0.4)]
      ),
      unit('s2', [], [f('s2', pt(50000, 50000), 'A', 0.85)]),
      unit('s3', [], []),
    ];
    const linear = (await analysis(units, p)).froc!;
    expect(linear.regions).toBe(2);
    expect(linear.falsePositives).toBe(2);
    expect(linear.points.map((x) => [x.fp, x.sensitivity])).toEqual([
      [0, 0.5],
      [1 / 3, 0.5],
      [2 / 3, 1],
    ]);
    expect(linear.sensitivities![1]).toBeCloseTo(0.75, 15);
    expect(linear.score).toBeCloseTo(0.875, 15);
    const step = (await analysis(units, { ...p, detection: { ...p.detection!, froc: { ...p.detection!.froc!, reader: 'step' } } })).froc!;
    expect(step.sensitivities).toEqual([0.5, 0.5, 1, 1, 1, 1]);
    expect(step.score).toBeCloseTo(0.833333, 6);
    // At the plan's threshold (0.5): R1 found (its duplicate at 0.8 is not a false positive), R2 at 0.4 is below,
    // the ITC hit is absorbed, and the two outside points are false positives.
    const a = await analysis(units, p);
    expect(a.totals).toMatchObject({ tp: 1, fn: 1, fp: 2, duplicates: 1, absorbed: 1, belowThreshold: 1, referenceObjects: 2 });
  });
});

describe('count agreement in the engine (§4.5)', () => {
  it('Bland-Altman with t and Bland-Altman 1999 intervals, Lin’s CCC with its Fisher-z interval, all with a patient bootstrap', async () => {
    const ref = REFS.analyses['intention-to-diagnose'].counts;
    const c = (await analysis()).counts!;
    expect(c).toMatchObject({ kind: 'count-agreement', scale: 'linear', normalise: 'count', unit: 'objects per slide', n: 21, clusters: 12 });
    expect(c.bias.estimate).toBeCloseTo(ref.linear.bias, 14);
    expect(c.sd).toBeCloseTo(ref.linear.sd, 14);
    expect(c.bias.interval).toMatchObject({ method: 'student-t' });
    expect(c.bias.interval!.low).toBeCloseTo(ref.linear.biasCi[0], 8);
    expect(c.bias.interval!.high).toBeCloseTo(ref.linear.biasCi[1], 8);
    expect(c.loaLow.estimate).toBeCloseTo(ref.linear.loaLow, 8);
    expect(c.loaHigh.estimate).toBeCloseTo(ref.linear.loaHigh, 8);
    expect(c.loaLow.interval).toMatchObject({ method: 'bland-altman-1999' });
    expect(c.loaLow.interval!.low).toBeCloseTo(ref.linear.loaLowCi[0], 8);
    expect(c.loaHigh.interval!.high).toBeCloseTo(ref.linear.loaHighCi[1], 8);
    expectBoot(c.bias, ref.linear.boot.bias);
    // The limits use the app's normal quantile (1e-9 from SciPy's), so the draws agree to about 1e-8.
    expectBoot(c.loaLow, ref.linear.boot.loaLow, 7);
    expectBoot(c.loaHigh, ref.linear.boot.loaHigh, 7);
    expect(c.ratio).toBeNull();
    expect(c.ccc.estimate).toBeCloseTo(ref.ccc.ccc, 14);
    expect(c.ccc.pearson).toBeCloseTo(ref.ccc.pearson, 14);
    expect(c.ccc.interval).toMatchObject({ method: 'fisher-z-lin' });
    expect(c.ccc.interval!.low).toBeCloseTo(ref.ccc.zLow, 8);
    expect(c.ccc.interval!.high).toBeCloseTo(ref.ccc.zHigh, 8);
    expectBoot(c.ccc, ref.ccc.boot);
  });
  it('log scale: differences of log(count + 0.5), back-transformed to a ratio', async () => {
    const ref = REFS.analyses['intention-to-diagnose'].counts.log;
    const c = (await analysis(UNITS, plan({ detection: { ...DETECTION, counts: { scale: 'log', normalise: 'count' } } }))).counts!;
    expect(c.bias.estimate).toBeCloseTo(ref.bias, 14);
    expect(c.ratio!.bias).toBeCloseTo(Math.exp(ref.bias), 14);
    // exp of limits that use the app's normal quantile: about 2e-9 relative.
    expect(c.ratio!.loaLow).toBeCloseTo(Math.exp(ref.loaLow), 7);
    expect(c.ratio!.loaHigh).toBeCloseTo(Math.exp(ref.loaHigh), 7);
  });
  it('per area: each count divided by its slide’s tissue area first', async () => {
    const c = (await analysis(UNITS, plan({ detection: { ...DETECTION, counts: { scale: 'linear', normalise: 'per-area' } } }))).counts!;
    expect(c.unit).toBe('objects per 2 mm² of tissue');
    const ref = REFS.analyses['intention-to-diagnose'].counts;
    // The same pairs, each over its own area: compare with the building block on those densities.
    const rows = UNITS.filter((u) => u.reference.positive !== null).sort((a, b) => (a.unitId < b.unitId ? -1 : 1));
    const area = rows.map((u) => maskAreaMm2(u.tissue!.maskPixels, u.tissue!.mpp, u.tissue!.downsample));
    const ba = limitsOfAgreement(
      ref.reference.map((x, i) => (x / area[i]!) * 2),
      ref.product.map((x, i) => (x / area[i]!) * 2),
      0.05,
      { scale: 'linear' }
    );
    expect(c.bias.estimate).toBeCloseTo(ba.bias, 13);
  });
});

// ---------------------------------------------------------------------------
// Hand-computed edge cases
// ---------------------------------------------------------------------------

describe('edge cases, worked by hand', () => {
  // Three slides of three patients, one product, points matched within 10 µm at 0.5 × 0.25 µm/px.
  // Each slide is 200 000 mask pixels at 16× of 0.5 × 0.25 µm: 200 000 × 8 × 4 × 1e-6 = 6.4 mm², 19.2 mm² in all.
  const img = (slideKey: string) => ({ kind: 'slide-level0' as const, slideKey, dims: [40000, 80000] as const, mppX: 0.5, mppY: 0.25, mppSource: 'file' as const, reader: 'tamias' as const });
  let n = 0;
  const pt = (slide: string, xUm: number, yUm: number, product: string, score?: number): Finding => ({
    id: `${slide}-${String(n++).padStart(3, '0')}`,
    image: img(slide),
    shape: { kind: 'point', x: xUm / 0.5, y: yUm / 0.25 },
    product,
    version: '1',
    source: { format: 'tamias-json', fileSha256: h('e'), index: n },
    ...(score === undefined ? {} : { score }),
  });
  const tissue = { maskPixels: 200_000, mpp: { x: 0.5, y: 0.25, source: 'file' as const }, downsample: { x: 16, y: 16 }, source: 'tissue-model' as const, sha256: h('b'), threshold: 0.5 };
  const slide = (id: string, refs: [number, number][], preds: [number, number, number][]): EvalUnit => ({
    unitId: id,
    clusterId: `patient-${id}`,
    level: 'slide',
    strata: {},
    reference: { positive: refs.length > 0, findings: refs.map(([x, y]) => pt(id, x, y, 'reference')) },
    scores: { A: preds.length ? Math.max(...preds.map((p) => p[2])) : 0 },
    findings: { A: preds.map(([x, y, s]) => pt(id, x, y, 'A', s)) },
    tissue,
  });
  const small = (over: Partial<AnalysisPlan> = {}) => plan({ bootstrap: { resamples: 50, seed: 7, cluster: 'patient' }, ...over });

  it('no detections: Se 0, no false positives (0 per mm², Garwood 0 to 3.6889 / 19.2 × 2), FROC 0 at every rate', async () => {
    const units = [slide('s1', [[100, 100], [900, 900]], []), slide('s2', [[500, 500]], []), slide('s3', [], [])];
    const a = await analysis(units, small());
    expect(a.totals).toMatchObject({ tp: 0, fp: 0, fn: 3, referenceObjects: 3 });
    expect(a.findingSensitivity.estimate).toBe(0);
    expect(a.falsePositivesPerSlide.estimate).toBe(0);
    expect(a.falsePositivesPerArea!.estimate).toBe(0);
    expect(a.falsePositivesPerArea!.denominator).toBeCloseTo(19.2, 12);
    expect(a.falsePositivesPerArea!.poisson!.low).toBe(0);
    expect(a.falsePositivesPerArea!.poisson!.high).toBeCloseTo((3.6888794541139354 / 19.2) * 2, 9);
    expect(a.froc!.points).toEqual([{ fp: 0, sensitivity: 0 }]);
    expect(a.froc!.sensitivities).toEqual([0, 0, 0, 0, 0, 0]);
    expect(a.froc!.score).toBe(0);
    // Counts: reference [2, 1, 0], product [0, 0, 0]: differences −2, −1, 0, bias −1, SD 1.
    expect(a.counts!.bias.estimate).toBe(-1);
    expect(a.counts!.sd).toBe(1);
    // The product's counts do not vary: CCC = 2·0 / (2/3 + 0 + 1) = 0, and the Pearson r it needs is undefined.
    expect(a.counts!.ccc.estimate).toBe(0);
    expect(a.counts!.ccc.interval).toBeNull();
    expect(a.counts!.ccc.reason).toMatch(/do not vary/);
  });

  it('no reference objects: sensitivity and FROC are not estimable, false positives are still counted', async () => {
    const units = [slide('s1', [], [[100, 100, 0.9]]), slide('s2', [], [[200, 200, 0.7], [800, 800, 0.3]]), slide('s3', [], [])];
    const a = await analysis(units, small());
    expect(a.totals).toMatchObject({ tp: 0, fn: 0, fp: 2, belowThreshold: 1, referenceObjects: 0 });
    expect(a.findingSensitivity.estimate).toBeNull();
    expect(a.findingSensitivity.reason).toMatch(/no reference objects/);
    // 2 false positives on 3 slides, and in 19.2 mm²: 2 / 19.2 × 2 = 0.208333 per 2 mm².
    expect(a.falsePositivesPerSlide.estimate).toBeCloseTo(2 / 3, 15);
    expect(a.falsePositivesPerArea!.estimate).toBeCloseTo(0.2083333333333333, 15);
    expect(a.froc!.score).toBeNull();
    expect(a.froc!.sensitivities).toBeNull();
    expect(a.froc!.reason).toMatch(/no reference objects/);
  });

  it('all false positives: Se 0 at every rate, every finding counted against the product', async () => {
    const units = [
      slide('s1', [[100, 100]], [[3000, 3000, 0.9], [4000, 4000, 0.8]]),
      slide('s2', [[500, 500]], [[6000, 6000, 0.6]]),
      slide('s3', [], [[7000, 7000, 0.55]]),
    ];
    const a = await analysis(units, small());
    expect(a.totals).toMatchObject({ tp: 0, fp: 4, fn: 2 });
    expect(a.findingSensitivity.estimate).toBe(0);
    expect(a.falsePositivesPerSlide.estimate).toBeCloseTo(4 / 3, 15);
    // Envelope: (0, 0), then 1, 2, 3, 4 false positives over 3 slides, all at Se 0.
    expect(a.froc!.points.map((p) => p.sensitivity)).toEqual([0, 0, 0, 0, 0]);
    expect(a.froc!.score).toBe(0);
  });

  it('duplicates are matched once: one true positive; ignored, or one false positive, as the plan says', async () => {
    // Two product points 2 µm from one reference object, scores 0.9 and 0.8.
    const units = [slide('s1', [[100, 100]], [[101, 101, 0.9], [99, 100, 0.8]]), slide('s2', [], []), slide('s3', [[2000, 2000]], [[2001, 2000, 0.7]])];
    const ignore = await analysis(units, small());
    expect(ignore.totals).toMatchObject({ tp: 2, fp: 0, fn: 0, duplicates: 1 });
    expect(ignore.findingSensitivity.estimate).toBe(1);
    // FROC: thresholds 0.9 (1 TP) and 0.7 (2 TP), no false positive: Se 1 from 0 FP on.
    expect(ignore.froc!.points).toEqual([{ fp: 0, sensitivity: 1 }]);
    expect(ignore.froc!.score).toBe(1);
    // The product counted the object twice: counts reference [1, 0, 1] and product [2, 0, 1].
    expect(ignore.counts!.bias.estimate).toBeCloseTo(1 / 3, 15);
    const p = small();
    const alarm = await analysis(units, { ...p, matching: { ...p.matching!, duplicates: 'false-alarm' } });
    expect(alarm.totals).toMatchObject({ tp: 2, fp: 1, fn: 0, duplicates: 0 });
    expect(alarm.falsePositivesPerSlide.estimate).toBeCloseTo(1 / 3, 15);
  });

  it('a slide with no output counts against the product under intention-to-diagnose and is left out under exclusion', async () => {
    const units = [slide('s1', [[100, 100]], [[101, 101, 0.9]]), { ...slide('s2', [[500, 500], [900, 900]], []), scores: { A: null } }, slide('s3', [], [])];
    const r = await results(units, small());
    const [itd, exc] = r.detection!.products[0]!.analyses;
    expect(r.detection!.products[0]!.failedSlides).toBe(1);
    expect(itd!.totals).toMatchObject({ tp: 1, fn: 2, fp: 0 });
    expect(itd!.slides).toBe(3);
    expect(exc!.totals).toMatchObject({ tp: 1, fn: 0, fp: 0 });
    expect(exc!.slides).toBe(2);
    expect(itd!.label).toMatch(/^Primary analysis, intention-to-diagnose/);
    expect(exc!.label).toMatch(/^Sensitivity analysis/);
  });
});

// ---------------------------------------------------------------------------
// The plan, determinism and the results contract
// ---------------------------------------------------------------------------

describe('the plan holds every detection parameter', () => {
  it('validates the detection settings', () => {
    expect(validatePlan(plan())).toEqual([]);
    const d = (over: Partial<DetectionPlan>) => plan({ detection: { ...DETECTION, ...over } });
    expect(validatePlan(d({ tissue: { source: 'tissue-model', modelSha256: null, modelThreshold: 0.5 } }))).toContain(
      'detection.tissue: a tissue model needs its SHA-256 and threshold, and only a tissue model has them'
    );
    expect(validatePlan(d({ tissue: { source: 'reference-annotation', modelSha256: h('b'), modelThreshold: null } }))).toContain(
      'detection.tissue: a tissue model needs its SHA-256 and threshold, and only a tissue model has them'
    );
    const none = { source: 'none' as const, modelSha256: null, modelThreshold: null };
    expect(validatePlan(d({ tissue: none, froc: { ...DETECTION.froc!, fpAxis: 'per-area' } }))).toContain('detection.froc: false positives per area need a tissue source');
    expect(validatePlan(d({ tissue: none, counts: { scale: 'linear', normalise: 'per-area' } }))).toContain('detection.counts: counts per area need a tissue source');
    expect(validatePlan(d({ froc: { ...DETECTION.froc!, rates: [1, 0.5] } }))).toContain('detection.froc.rates must be in ascending order, each once');
    expect(validatePlan(d({ areaMm2: 0 }))).toContain('detection.areaMm2 must be above 0');
    expect(validatePlan(plan({ matching: { ...plan().matching!, assignment: 'max-cardinality' } }))).toContain(
      'detection.froc needs greedy matching by score (matching.assignment greedy-score), so the curve nests'
    );
    expect(validatePlan(plan({ matching: null }))).toContain('detection needs a matching rule (matching)');
    expect(draftPlan({ title: 't', domain: 'pathology', intendedUse: 'u', population: { description: 'd', sites: ['s'] }, products: [{ id: 'A', name: 'A', version: '1' }], productUnderTest: 'A' }).detection).toBeNull();
  });
  it('the CAMELYON16 preset: 75 µm, ITC regions ignored, several hits on a region count once, six rates, linear reader', () => {
    const p = camelyon16Froc({ x: 0.243, y: 0.243, source: 'file' });
    expect(p.matching).toMatchObject({ criterion: 'point-in-dilated-polygon', threshold: 75, unit: 'um', assignment: 'greedy-score', duplicates: 'ignore', ignoreLabels: ['itc'] });
    expect(p.detection.froc).toEqual({ fpAxis: 'per-slide', rates: [0.25, 0.5, 1, 2, 4, 8], reader: 'linear' });
  });
  it('changing the tissue source, the area unit or the FROC rates after the lock changes the plan hash and is an amendment (T5)', async () => {
    const p = plan();
    const edits: AnalysisPlan[] = [
      plan({ detection: { ...DETECTION, tissue: { ...DETECTION.tissue, modelSha256: h('c') } } }),
      plan({ detection: { ...DETECTION, tissue: { ...DETECTION.tissue, modelThreshold: 0.4 } } }),
      plan({ detection: { ...DETECTION, areaMm2: 1 } }),
      plan({ detection: { ...DETECTION, froc: { ...DETECTION.froc!, rates: [0.125, ...REFS.rates] } } }),
      plan({ detection: { ...DETECTION, counts: null } }),
    ];
    const sha = await planSha256(p);
    for (const next of edits) {
      expect(await planSha256(next)).not.toBe(sha);
      const c = classifyChange({ plan: p, data: DATA, dataSha256: h('f') }, { plan: next, data: DATA, dataSha256: h('f') });
      expect(c.kind).toBe('amendment');
      expect(c.changedFields).toEqual(['detection']);
    }
  });
  it('no detection plan: no detection results', async () => {
    const r = await results(UNITS, plan({ detection: null }));
    expect(r.detection).toBeNull();
  });
});

describe('deterministic for a given plan seed', () => {
  it('the same plan gives identical results; shuffled slides and findings too, to the last digit', async () => {
    const a = await results();
    const b = await results();
    expect(b).toStrictEqual(a);
    const rows = shuffled(UNITS, 5).map((u, i) => ({
      ...u,
      reference: { ...u.reference, findings: shuffled(u.reference.findings ?? [], i) },
      findings: Object.fromEntries(Object.entries(u.findings ?? {}).map(([k, v]) => [k, shuffled(v, i + 100)])),
    }));
    expect(await results(rows)).toStrictEqual(a);
    expect(await resultsDigest(await results(rows))).toBe(await resultsDigest(a));
  });
  it('another seed moves the bootstrap bounds only', async () => {
    const a = (await results()).detection!.products[0]!.analyses[0]!;
    const b = (await results(UNITS, plan({ bootstrap: { resamples: REFS.resamples, seed: 99, cluster: 'patient' } }))).detection!.products[0]!.analyses[0]!;
    expect(b.falsePositivesPerArea!.estimate).toBe(a.falsePositivesPerArea!.estimate);
    expect(b.froc!.score).toBe(a.froc!.score);
    expect(b.falsePositivesPerArea!.bootstrap.seed).toBe(99);
    expect([b.falsePositivesPerArea!.bootstrap.low, b.froc!.bootstrap.low, b.counts!.ccc.bootstrap.low]).not.toEqual([
      a.falsePositivesPerArea!.bootstrap.low,
      a.froc!.bootstrap.low,
      a.counts!.ccc.bootstrap.low,
    ]);
  });
  it('resampling single slides is stated in every interval', async () => {
    const a = (await results(UNITS, plan({ bootstrap: { resamples: 50, seed: 1, cluster: 'unit' } }))).detection!.products[0]!.analyses[0]!;
    const measures: { bootstrap: DetectionRate['bootstrap'] }[] = [a.findingSensitivity, a.falsePositivesPerSlide, a.falsePositivesPerArea!, a.froc!, a.counts!.bias, a.counts!.ccc];
    for (const m of measures) {
      expect(m.bootstrap.resampled).toBe('unit');
      expect(m.bootstrap.clusters).toBe(21);
    }
  });
  it('every measure carries its unit and n, and every interval its method', async () => {
    const a = await analysis();
    const rates: DetectionRate[] = [a.findingSensitivity, a.falsePositivesPerSlide, a.falsePositivesPerArea!];
    for (const m of rates) {
      expect(typeof m.unit).toBe('string');
      expect(m.n).toBe(21);
      expect(m.bootstrap.method).toBe('cluster-bootstrap');
    }
    const f: FrocResult = a.froc!;
    expect(f.n).toBe(21);
    const c: CountAgreement = a.counts!;
    expect(c.n).toBe(21);
    for (const i of [c.bias.interval, c.loaLow.interval, c.loaHigh.interval, c.ccc.interval]) expect(typeof i!.method).toBe('string');
  });
});

describe('web and desktop parity', () => {
  it('the detection code has no platform branch (no Tauri, window or navigator)', () => {
    for (const f of ['src/lib/results/detection.ts', 'src/lib/stats/froc.ts', 'src/lib/stats/poisson.ts', 'src/lib/agreement/continuous.ts', 'src/lib/pathology/mpp-source.ts']) {
      expect(readFileSync(join(__dirname, '..', f), 'utf8'), f).not.toMatch(/@tauri-apps|__TAURI|isTauri|isDesktop|\bwindow\.|\bnavigator\.|\bdocument\./);
    }
  });
});

describe('count agreement through the continuous-agreement engine (#288 E2)', () => {
  // SHA-256 of the canonical results JSON, computed before H1's count agreement moved onto
  // src/lib/agreement/continuous.ts (base e1f394f): every H1 number is unchanged, to the byte.
  // Re-pinned once when #310 added slideDisplay.colourProfile to pathology plans: a field-by-field
  // diff of the four results showed only planSha256 and lockSha256 changed, every number the same.
  const PINNED_H1: [string, AnalysisPlan, string][] = [
    ['linear counts, patients', plan(), 'f24c3b1d65f8583bce97f9b3674bc19df8da35f220e8a478ba119d4428bc0e1e'],
    ['log counts, patients', plan({ detection: { ...DETECTION, counts: { scale: 'log', normalise: 'count' } } }), '6f5a80be5baa77fdd4b59d1f1aabfc3a5d29d756e8c931f7686ebea59e2e0973'],
    ['counts per area, patients', plan({ detection: { ...DETECTION, counts: { scale: 'linear', normalise: 'per-area' } } }), '460850d164e0770201aeebd1b3db367fdb3c082b8d086aaa255039146d521c76'],
    ['linear counts, single slides', plan({ bootstrap: { resamples: REFS.resamples, seed: REFS.seed, cluster: 'unit' } }), '8c1c0c5045e6db2bdcbe0410a8ecc37422eb1aba0c1b644f2fc4a94dd46bf055'],
  ];
  for (const [name, p, digest] of PINNED_H1) {
    it(`H1 results are unchanged to the byte: ${name}`, async () => {
      expect(await resultsDigest(await results(UNITS, p))).toBe(digest);
    });
  }
});
