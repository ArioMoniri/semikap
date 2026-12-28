/**
 * Every bootstrap in the app against the exhaustive-bootstrap reference
 * (#288 E9; tests/exhaustive-bootstrap.ts).
 *
 * On 5 to 7 clusters every resample is listed (C(2n − 1, n) multisets with
 * their multinomial weights), which gives the ideal bootstrap distribution
 * (B = ∞) exactly. The app's own seeded bootstrap, run with a large B, must
 * then land on the ideal percentile limit within a stated Monte Carlo
 * tolerance: its limit at level p must be a value of the ideal distribution
 * between the ideal limits at p − ε and p + ε, with ε = 6 binomial standard
 * errors at p (`mcTolerance`; at B = 20 000 and p = 2.5% that is ε = 0.0066).
 * Where that window holds a single value the app must return it to the last
 * digit. Where the app's draws can be seen, their Kolmogorov distance from the
 * ideal distribution must be within the DKW bound at 10⁻⁹, and degenerate
 * draws and bootstrap p-values must be within 6 standard errors (12 for a
 * two-sided p). No generator has to match.
 *
 * The statistic on each multiset is computed two ways:
 * - from first principles here (pooled sums, a mean, a median, the reader
 *   difference) for the stats modules;
 * - by "plug-in" for the results engine and the detection metrics: the
 *   engine's own point estimate on the resampled units (each copy of a drawn
 *   patient renamed so it is a new patient). Those point estimates are pinned
 *   to SciPy and statsmodels in tests/results-engine.test.ts and
 *   tests/detection-metrics.test.ts, so this checks the resampling itself:
 *   which clusters are drawn, how their units enter, what is dropped.
 *
 * Quantile rules. Every percentile limit is an order statistic of the N
 * sorted finite draws at index round(p · (N − 1)) (nearest rank, not
 * Hyndman & Fan type 7), except the benchmark median interval, which takes
 * floor(0.025 (B − 1)) and ceil(0.975 (B − 1)), and the rank figure, which
 * interpolates (type 7). The rule is pinned exactly on the draws where they
 * can be seen (stats/cluster-bootstrap.ts, behind the engine and the
 * detection metrics, through its statistic callback) or replayed
 * (bootstrapDiffCI and bootstrapMedianCI, with the same mulberry32 stream).
 * All three rules have the same B = ∞ limit, which is what the rest checks.
 *
 * External pins (tests/fixtures/exhaustive-bootstrap/r-boot.json), written by
 * a short R script run locally (R 4.3.3, boot 1.3-30): an independent R
 * enumeration of the same multisets with `dmultinom` weights, and
 * `boot(data, statistic, R = 999999)` after `set.seed(288)` with
 * `boot.ci(type = c("perc", "bca"), L = empinf(b, type = "jack"))`, for the
 * mean of 6 values and a ratio of sums over 6 patients. boot's BCa takes
 * z₀ = Φ⁻¹(P(T* < θ̂)), without the half weight for ties the app's reader
 * interval gives, so both are listed.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readersVsAi, majorityRead } from '../src/lib/agreement/reader-band';
import { bootstrapRanks } from '../src/lib/benchmark/figures';
import { bootstrapMedianCI } from '../src/lib/benchmark/report-tables';
import { byCodePoint } from '../src/lib/plan/canonical';
import { buildDataFingerprint, type FileFingerprint } from '../src/lib/plan/fingerprint';
import { draftPlan, type AnalysisPlan, type DeclaredPrevalence } from '../src/lib/plan/plan';
import { createStudy, lockedAnalysis, lockStudy, type StudyContext } from '../src/lib/plan/study';
import { detectionResults, type DetectionAnalysis } from '../src/lib/results/detection';
import {
  computeResults,
  type BootstrapInterval,
  type StudyResults,
} from '../src/lib/results/engine';
import {
  clusterBootstrap,
  clusterRatioBootstrap,
  clusterRowsBootstrap,
  type ClusterBootstrapStat,
} from '../src/lib/stats/cluster-bootstrap';
import { normalQuantile } from '../src/lib/stats/normal';
import { bootstrapDiffCI, mulberry32, pairedClusterBootstrap } from '../src/lib/stats/paired-tests';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';
import type { EvalUnit, QcAssessed } from '../src/lib/study/eval-unit';
import {
  acceleration,
  bcaLevel,
  dkwTolerance,
  exhaustiveBootstrap,
  exhaustiveBootstrapMany,
  expand,
  mcTolerance,
  multisetCount,
  nearestRank,
  type ExactDistribution,
} from './exhaustive-bootstrap';

const R_BOOT = JSON.parse(
  readFileSync(join(__dirname, 'fixtures', 'exhaustive-bootstrap', 'r-boot.json'), 'utf8')
) as Record<
  'mean' | 'ratio',
  {
    multisets: number;
    estimate: number;
    mean: number;
    variance: number;
    exactPercentile: [number, number];
    exactBcaMid: { z0: number; a: number; levels: [number, number]; limits: [number, number] };
    exactBcaBelow: { z0: number; levels: [number, number]; limits: [number, number] };
    boot: { R: number; seed: number; percentile: [number, number]; bca: [number, number] };
  }
>;

const ALPHA = 0.05;
const LEVELS = [ALPHA / 2, 1 - ALPHA / 2] as const;

/**
 * The app's limits against the ideal ones. `valid` is the number of finite
 * draws the app kept. When `exact` is asked, the ideal limit must be far
 * enough from every jump of F that the app has to return it to the last digit.
 */
function expectLimits(
  e: ExactDistribution,
  low: number | null,
  high: number | null,
  valid: number
) {
  [low, high].forEach((v, i) => {
    const p = LEVELS[i]!;
    const w = e.window(p, mcTolerance(p, valid));
    expect(v).not.toBeNull();
    expect(v!).toBeGreaterThanOrEqual(w.low - 1e-12);
    expect(v!).toBeLessThanOrEqual(w.high + 1e-12);
    if (w.exact) expect(v!).toBeCloseTo(e.quantile(p), 12);
  });
}

/** Degenerate draws: the app's share within 6 binomial standard errors of the ideal one. */
function expectDegenerate(e: ExactDistribution, degenerate: number, B: number) {
  const q = e.degenerateShare;
  expect(Math.abs(degenerate / B - q)).toBeLessThanOrEqual(
    6 * Math.sqrt((q * (1 - q)) / B) + 1e-12
  );
}

function expectBoot(
  e: ExactDistribution,
  b: Pick<BootstrapInterval, 'low' | 'high' | 'validDraws' | 'degenerateDraws' | 'B'>
) {
  expectLimits(e, b.low, b.high, b.validDraws);
  expectDegenerate(e, b.degenerateDraws, b.B);
}

/** Group items by key, in code-point order of the key (the order the app takes patients in). */
function groups<T>(items: readonly T[], key: (x: T) => string): T[][] {
  const m = new Map<string, T[]>();
  for (const x of items) {
    const k = key(x);
    const g = m.get(k);
    if (g) g.push(x);
    else m.set(k, [x]);
  }
  return [...m.keys()].sort(byCodePoint).map((k) => m.get(k)!);
}

/**
 * The plug-in statistics on every resample of whole clusters: each drawn
 * copy of a cluster after the first is renamed, so it is a new patient with
 * new units, and `stats` gets the resampled units.
 */
function plugIn(
  units: readonly EvalUnit[],
  clusterOf: (u: EvalUnit) => string,
  stats: (draw: EvalUnit[]) => number[]
): ExactDistribution[] {
  const gs = groups(units, clusterOf);
  return exhaustiveBootstrapMany([gs.length], ([c]) => {
    const draw: EvalUnit[] = [];
    gs.forEach((g, i) => {
      for (let k = 0; k < c![i]!; k++)
        for (const u of g)
          draw.push(
            k === 0 ? u : { ...u, unitId: `${u.unitId}~${k}`, clusterId: `${u.clusterId}~${k}` }
          );
    });
    return stats(draw);
  });
}

const num = (x: number | null | undefined) => (x === null || x === undefined ? NaN : x);

/** Run a cluster bootstrap and keep its draws (the first call of the statistic is the observed value). */
function recording<A extends unknown[]>(
  f: (stat: (...a: A) => number) => ClusterBootstrapStat,
  stat: (...a: A) => number
): { r: ClusterBootstrapStat; draws: number[] } {
  const seen: number[] = [];
  const r = f((...a: A) => {
    const v = stat(...a);
    seen.push(v);
    return v;
  });
  return { r, draws: seen.slice(1).filter(Number.isFinite) };
}

/** The draws of a run match the ideal distribution, and its limits are its own order statistics at round(p(N − 1)). */
function expectDraws(e: ExactDistribution, r: ClusterBootstrapStat, draws: number[]) {
  expect(draws.length).toBe(r.validDraws);
  expect(e.ksDistance(draws)).toBeLessThanOrEqual(dkwTolerance(draws.length));
  const s = [...draws].sort((a, b) => a - b);
  expect(r.low).toBe(nearestRank(s, ALPHA / 2));
  expect(r.high).toBe(nearestRank(s, 1 - ALPHA / 2));
}

// ---------------------------------------------------------------------------
// The reference itself
// ---------------------------------------------------------------------------

describe('the exhaustive reference', () => {
  it('lists C(2n − 1, n) multisets whose weights add to n^n (Fisher & Hall 1991)', () => {
    const expected = [1, 3, 10, 35, 126, 462, 1716, 6435];
    for (let n = 1; n <= 8; n++) {
      expect(multisetCount(n)).toBe(expected[n - 1]);
      const e = exhaustiveBootstrap([n], () => 1);
      expect(e.multisets).toBe(expected[n - 1]);
      expect(e.total).toBe(n ** n);
      expect(e.atoms).toEqual([{ value: 1, weight: n ** n }]);
    }
    // Strata are drawn independently: 3³ · 4⁴ ordered draws, 10 · 35 multisets.
    const s = exhaustiveBootstrap([3, 4], () => 0);
    expect(s.total).toBe(27 * 256);
    expect(s.multisets).toBe(350);
  });

  it('gives the exact bootstrap mean and variance of a sample mean: x̄ and σ̂²/n with σ̂² = Σ(x − x̄)²/n', () => {
    // Efron & Tibshirani (1993) §5.2: the ideal bootstrap SE of the mean is σ̂/√n with the plug-in σ̂.
    const x = [1.3, 2.1, 2.9, 4.6, 6.2, 9.7];
    const n = x.length;
    const e = exhaustiveBootstrap([n], ([c]) => c!.reduce((s, k, i) => s + k * x[i]!, 0) / n);
    const m = x.reduce((a, b) => a + b, 0) / n;
    const plug = x.reduce((a, v) => a + (v - m) ** 2, 0) / n;
    const mo = e.moments();
    expect(mo.mean).toBeCloseTo(m, 13);
    expect(mo.variance).toBeCloseTo(plug / n, 13);
  });

  it('matches an independent R enumeration and R boot (R = 999 999) for the mean of 6 values', () => {
    const ref = R_BOOT.mean;
    const x = [1.3, 2.1, 2.9, 4.6, 6.2, 9.7];
    const e = exhaustiveBootstrap([6], ([c]) => c!.reduce((s, k, i) => s + k * x[i]!, 0) / 6);
    expect(e.multisets).toBe(ref.multisets);
    expect(e.moments().mean).toBeCloseTo(ref.mean, 12);
    expect(e.moments().variance).toBeCloseTo(ref.variance, 12);
    expect(e.quantile(0.025)).toBeCloseTo(ref.exactPercentile[0], 12);
    expect(e.quantile(0.975)).toBeCloseTo(ref.exactPercentile[1], 12);
    const jack = x.map((_, i) => x.filter((_, j) => j !== i).reduce((a, b) => a + b, 0) / 5);
    for (const [ties, r] of [
      ['mid', ref.exactBcaMid],
      ['below', ref.exactBcaBelow],
    ] as const) {
      const b = e.bcaLevels(ref.estimate, jack, LEVELS, ties);
      // The app's normal quantile is good to about 1e-10, R's qnorm to the last digit.
      expect(b.z0).toBeCloseTo(r.z0, 9);
      expect(b.levels[0]).toBeCloseTo(r.levels[0], 9);
      expect(b.levels[1]).toBeCloseTo(r.levels[1], 9);
      expect(e.quantile(b.levels[0]!)).toBeCloseTo(r.limits[0], 12);
      expect(e.quantile(b.levels[1]!)).toBeCloseTo(r.limits[1], 12);
    }
    expect(acceleration(jack)).toBeCloseTo(ref.exactBcaMid.a, 12);
    // boot's Monte Carlo limits land on the exhaustive ones (percentile, and BCa with boot's tie rule).
    expectLimits(e, ref.boot.percentile[0], ref.boot.percentile[1], ref.boot.R);
    expect(ref.boot.bca[0]).toBeCloseTo(ref.exactBcaBelow.limits[0], 12);
    expect(ref.boot.bca[1]).toBeCloseTo(ref.exactBcaBelow.limits[1], 12);
  });

  it('matches R for a ratio of sums over 6 patients (sensitivity ΣTP / Σpositives)', () => {
    const ref = R_BOOT.ratio;
    const tp = [1, 0, 2, 1, 3, 0];
    const pos = [1, 1, 3, 2, 3, 2];
    const ratio = (c: readonly number[]) =>
      c.reduce((s, k, i) => s + k * tp[i]!, 0) / c.reduce((s, k, i) => s + k * pos[i]!, 0);
    const e = exhaustiveBootstrap([6], ([c]) => ratio(c!));
    expect(e.multisets).toBe(ref.multisets);
    expect(e.moments().mean).toBeCloseTo(ref.mean, 12);
    expect(e.moments().variance).toBeCloseTo(ref.variance, 12);
    expect(e.quantile(0.025)).toBeCloseTo(ref.exactPercentile[0], 12);
    expect(e.quantile(0.975)).toBeCloseTo(ref.exactPercentile[1], 12);
    const jack = tp.map((_, i) => ratio(tp.map((_, j) => (j === i ? 0 : 1))));
    const mid = e.bcaLevels(ref.estimate, jack, LEVELS, 'mid');
    expect(mid.a).toBeCloseTo(ref.exactBcaMid.a, 12);
    expect(mid.levels[0]).toBeCloseTo(ref.exactBcaMid.levels[0], 9);
    expect(mid.levels[1]).toBeCloseTo(ref.exactBcaMid.levels[1], 9);
    expectLimits(e, ref.boot.percentile[0], ref.boot.percentile[1], ref.boot.R);
    // The same patients through the app's patient bootstrap.
    const rows = tp.map((t, i) => ({ id: `p${i + 1}`, tp: t, pos: pos[i]! }));
    const r = clusterRatioBootstrap(
      rows,
      (x) => x.tp,
      (x) => x.pos,
      { clusterOf: (x) => x.id, B: 100_000, seed: 288 }
    );
    expect(r.estimate).toBe(ref.estimate);
    expectLimits(e, r.low, r.high, r.validDraws);
    expect(r.low).toBeCloseTo(ref.boot.percentile[0], 12);
    expect(r.high).toBeCloseTo(ref.boot.percentile[1], 12);
  });
});

// ---------------------------------------------------------------------------
// stats/cluster-bootstrap.ts (S1): ratios, strata, rows
// ---------------------------------------------------------------------------

/** 6 patients, 1 to 3 exams each: TP and reference positives per exam. p4 and p6 have no positive exam. */
const EXAMS = [
  { id: 'e1', patient: 'p1', tp: 1, pos: 1 },
  { id: 'e2', patient: 'p1', tp: 0, pos: 0 },
  { id: 'e3', patient: 'p2', tp: 0, pos: 1 },
  { id: 'e4', patient: 'p3', tp: 1, pos: 1 },
  { id: 'e5', patient: 'p3', tp: 0, pos: 1 },
  { id: 'e6', patient: 'p3', tp: 1, pos: 1 },
  { id: 'e7', patient: 'p4', tp: 0, pos: 0 },
  { id: 'e8', patient: 'p5', tp: 1, pos: 1 },
  { id: 'e9', patient: 'p5', tp: 1, pos: 1 },
  { id: 'e10', patient: 'p6', tp: 0, pos: 0 },
];
type Exam = (typeof EXAMS)[number];
const pooled = (gs: readonly (readonly Exam[])[], c: readonly number[]) => {
  let t = 0;
  let p = 0;
  gs.forEach((g, i) => {
    for (const x of g) {
      t += c[i]! * x.tp;
      p += c[i]! * x.pos;
    }
  });
  return p === 0 ? NaN : t / p;
};

describe('stats/cluster-bootstrap against the exhaustive reference', () => {
  const B = 50_000;

  it('patient bootstrap of a ratio (6 patients, 462 multisets, draws with no positive dropped)', () => {
    const gs = groups(EXAMS, (x) => x.patient);
    const e = exhaustiveBootstrap([gs.length], ([c]) => pooled(gs, c!));
    expect(e.multisets).toBe(462);
    // Only p4 and p6 drawn: (2/6)^6 of the ordered draws.
    expect(e.degenerate).toBe(2 ** 6);
    const opts = { clusterOf: (x: Exam) => x.patient, B, seed: 2026, nullValue: 0.5 };
    const { r, draws } = recording<[readonly number[]]>(
      (stat) => clusterBootstrap(EXAMS, (x) => [x.tp, x.pos], stat, opts),
      (s) => (s[1]! === 0 ? NaN : s[0]! / s[1]!)
    );
    const ratio = clusterRatioBootstrap(
      EXAMS,
      (x) => x.tp,
      (x) => x.pos,
      opts
    );
    expect([ratio.low, ratio.high, ratio.validDraws]).toEqual([r.low, r.high, r.validDraws]);
    expectLimits(e, r.low, r.high, r.validDraws);
    expectDegenerate(e, r.degenerateDraws, B);
    expectDraws(e, r, draws);
    // Two-sided p against 0.5: within 6 binomial standard errors.
    const p = e.pValue(0.5);
    expect(Math.abs(r.pValue! - p)).toBeLessThanOrEqual(
      6 * Math.sqrt((p * (1 - p)) / r.validDraws) * 2
    );
  });

  it('single-unit bootstrap of the same ratio (each of 7 exams its own cluster, 1716 multisets)', () => {
    const exams = EXAMS.slice(0, 7);
    const e = exhaustiveBootstrap([7], ([c]) =>
      pooled(
        exams.map((x) => [x]),
        c!
      )
    );
    expect(e.multisets).toBe(1716);
    const { r, draws } = recording<[readonly number[]]>(
      (stat) =>
        clusterBootstrap(exams, (x) => [x.tp, x.pos], stat, { clusterOf: (x) => x.id, B, seed: 7 }),
      (s) => (s[1]! === 0 ? NaN : s[0]! / s[1]!)
    );
    expectLimits(e, r.low, r.high, r.validDraws);
    expectDegenerate(e, r.degenerateDraws, B);
    expectDraws(e, r, draws);
  });

  it('stratified patient bootstrap (strata of 3 and 3 patients, each resampled within itself)', () => {
    const site = (x: Exam) => (['p1', 'p2', 'p3'].includes(x.patient) ? 'site-1' : 'site-2');
    const s1 = groups(
      EXAMS.filter((x) => site(x) === 'site-1'),
      (x) => x.patient
    );
    const s2 = groups(
      EXAMS.filter((x) => site(x) === 'site-2'),
      (x) => x.patient
    );
    const e = exhaustiveBootstrap([3, 3], ([a, b]) => {
      const all = [...s1, ...s2];
      return pooled(all, [...a!, ...b!]);
    });
    expect(e.multisets).toBe(100);
    // site-1 always draws a positive, so no draw is degenerate.
    expect(e.degenerate).toBe(0);
    const { r, draws } = recording<[readonly number[]]>(
      (stat) =>
        clusterBootstrap(EXAMS, (x) => [x.tp, x.pos], stat, {
          clusterOf: (x) => x.patient,
          stratumOf: site,
          B,
          seed: 11,
        }),
      (s) => s[0]! / s[1]!
    );
    expect(r.strata).toBe(2);
    expectLimits(e, r.low, r.high, r.validDraws);
    expectDraws(e, r, draws);
  });

  it('patient bootstrap of an AUC from the drawn units (clusterRowsBootstrap)', () => {
    const units = [
      { id: 'u1', patient: 'p1', pos: true, s: 0.9 },
      { id: 'u2', patient: 'p1', pos: false, s: 0.4 },
      { id: 'u3', patient: 'p2', pos: true, s: 0.35 },
      { id: 'u4', patient: 'p3', pos: false, s: 0.2 },
      { id: 'u5', patient: 'p3', pos: false, s: 0.6 },
      { id: 'u6', patient: 'p4', pos: true, s: 0.7 },
      { id: 'u7', patient: 'p5', pos: false, s: 0.1 },
      { id: 'u8', patient: 'p5', pos: true, s: 0.6 },
      { id: 'u9', patient: 'p6', pos: false, s: 0.5 },
    ];
    type U = (typeof units)[number];
    const auc = (d: readonly U[]) => {
      const P = d.filter((x) => x.pos);
      const N = d.filter((x) => !x.pos);
      if (!P.length || !N.length) return NaN;
      let w = 0;
      for (const p of P) for (const n of N) w += p.s > n.s ? 1 : p.s === n.s ? 0.5 : 0;
      return w / (P.length * N.length);
    };
    const gs = groups(units, (x) => x.patient);
    const e = exhaustiveBootstrap([gs.length], ([c]) => auc(expand(gs, c!).flat()));
    const { r, draws } = recording<[readonly U[]]>(
      (stat) =>
        clusterRowsBootstrap(units, stat, {
          clusterOf: (x) => x.patient,
          unitKey: (x) => x.id,
          B,
          seed: 5,
        }),
      auc
    );
    expectLimits(e, r.low, r.high, r.validDraws);
    expectDegenerate(e, r.degenerateDraws, B);
    expectDraws(e, r, draws);
  });
  it('reads its limits at index round(p · (N − 1)) of the sorted finite draws (nearest rank, not type 7)', () => {
    // 12 patients with real-valued sums, so neighbouring draws differ and an off-by-one rule would show.
    const rows = Array.from({ length: 12 }, (_, i) => ({
      id: `p${String(i).padStart(2, '0')}`,
      x: Math.sqrt(i + 2),
      y: 1 + Math.cbrt(i + 3),
    }));
    for (const B of [999, 2000, 4001]) {
      const { r, draws } = recording<[readonly number[]]>(
        (stat) =>
          clusterBootstrap(rows, (q) => [q.x, q.y], stat, { clusterOf: (q) => q.id, B, seed: 31 }),
        (t) => t[0]! / t[1]!
      );
      const s = [...draws].sort((a, b) => a - b);
      const i = Math.round(0.025 * (B - 1));
      expect(s[i - 1]).not.toBe(s[i]);
      expect(r.low).toBe(s[i]);
      expect(r.high).toBe(s[Math.round(0.975 * (B - 1))]);
    }
  });
});

// ---------------------------------------------------------------------------
// The results engine (S2/S3): every bootstrap interval of a study
// ---------------------------------------------------------------------------

const ENGINE_UNITS = (
  JSON.parse(
    readFileSync(join(__dirname, 'fixtures', 'results-engine', 'units.json'), 'utf8')
  ) as EvalUnit[]
).filter((u) => ['p01', 'p02', 'p03', 'p04', 'p05', 'p06'].includes(u.clusterId));
const h = (c: string) => c.repeat(64);
const ctx: StudyContext = {
  actor: 'Dr A',
  now: '2026-12-01T10:00:00.000Z',
  appVersion: '0.22.0',
  statsVersion: STATS_MODULE_VERSION,
};
const file = (
  role: FileFingerprint['role'],
  c: string,
  productId: string | null = null
): FileFingerprint => ({
  role,
  productId,
  format: 'csv',
  size: 100,
  bytesSha256: h(c),
  contentSha256: h(c),
});

function enginePlan(
  B: number,
  seed: number,
  cluster: 'patient' | 'unit',
  only?: 'intention-to-diagnose' | 'exclude',
  prevalences?: DeclaredPrevalence[]
): AnalysisPlan {
  const p = draftPlan({
    title: 'Chest X-ray triage, 2026 cohort',
    domain: 'radiology',
    intendedUse: 'Flag adult chest radiographs with a suspected nodule for priority reading.',
    population: {
      description: 'Adults, consecutive outpatient exams',
      sites: ['site-1', 'site-2'],
    },
    products: [
      { id: 'A', name: 'Product A', version: '3.1' },
      { id: 'B', name: 'Product B', version: '1.0' },
    ],
    productUnderTest: 'A',
  });
  return {
    ...p,
    endpoints: {
      primary: { id: 'primary', metric: 'sensitivity', productId: 'A', target: null },
      secondary: [
        { id: 'auc-a', metric: 'auc', productId: 'A', target: null },
        { id: 'auc-b', metric: 'auc', productId: 'B', target: null },
      ],
    },
    thresholds: [
      { productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' },
      { productId: 'B', threshold: 0.4, positiveWhen: 'score>=threshold' },
    ],
    vendorPairs: [{ a: 'A', b: 'B', tests: ['mcnemar-exact', 'delong-paired'] }],
    bootstrap: { resamples: B, seed, cluster },
    alpha: ALPHA,
    ...(prevalences ? { prevalences } : {}),
    // The plug-in runs need one rule only (half the work).
    ...(only
      ? {
          failureHandling: {
            ...p.failureHandling,
            primary: only,
            sensitivityAnalysis: 'none' as const,
          },
        }
      : {}),
  };
}

async function engine(
  B: number,
  seed: number,
  cluster: 'patient' | 'unit',
  only?: 'intention-to-diagnose' | 'exclude',
  prevalences?: DeclaredPrevalence[]
) {
  const data = buildDataFingerprint([
    file('cases', 'a'),
    file('reference', 'b'),
    file('output', 'c', 'A'),
    file('output', 'd', 'B'),
  ]);
  const s = await lockStudy(
    await createStudy(enginePlan(B, seed, cluster, only, prevalences), { ...ctx, id: 'study_e9' }),
    data,
    ctx
  );
  const a = lockedAnalysis(s, ctx);
  return (units: readonly EvalUnit[]) => computeResults(a, units);
}

type EngineStat = {
  name: string;
  read: (r: StudyResults) => { estimate: number | null; boot: BootstrapInterval };
};
const ENGINE_STATS = (rule: 'intention-to-diagnose' | 'exclude', product: 0 | 1): EngineStat[] => {
  const an = (r: StudyResults) =>
    r.products[product]!.analyses.find((x) => x.failureRule === rule)!;
  const prop = (
    k: 'sensitivity' | 'specificity' | 'falseAlarmRate' | 'falseAlarmsPer100'
  ): EngineStat => ({
    name: `${k} ${product} ${rule}`,
    read: (r) => ({ estimate: an(r)[k]!.estimate, boot: an(r)[k]!.bootstrap }),
  });
  return [
    prop('sensitivity'),
    prop('specificity'),
    prop('falseAlarmRate'),
    prop('falseAlarmsPer100'),
    {
      name: `auc ${product} ${rule}`,
      read: (r) => ({ estimate: an(r).auc!.estimate, boot: an(r).auc!.bootstrap }),
    },
  ];
};
const PAIR_STAT = (rule: 'intention-to-diagnose' | 'exclude'): EngineStat => ({
  name: `ΔAUC ${rule}`,
  read: (r) => {
    const a = r.vendorPairs[0]!.analyses.find((x) => x.failureRule === rule)!.auc!;
    return { estimate: a.difference, boot: a.bootstrap };
  },
});

/** Units the analysis keeps: a reference, and (under exclusion) an output from every product it needs. */
const keep = (
  units: readonly EvalUnit[],
  rule: 'intention-to-diagnose' | 'exclude',
  products: readonly string[]
) =>
  units.filter(
    (u) =>
      u.reference.positive !== null &&
      (rule === 'intention-to-diagnose' || products.every((p) => u.scores[p] !== null))
  );

describe('results engine (S2/S3) against the exhaustive reference', () => {
  const B = 20_000;
  for (const cluster of ['patient', 'unit'] as const) {
    // By patient: 12 exams of 6 patients (462 multisets). By unit: 6 exams of 4 patients.
    const units =
      cluster === 'patient'
        ? ENGINE_UNITS
        : ENGINE_UNITS.filter((u) =>
            ['e001', 'e002', 'e003', 'e004', 'e006', 'e008'].includes(u.unitId)
          );
    const key = cluster === 'patient' ? (u: EvalUnit) => u.clusterId : (u: EvalUnit) => u.unitId;
    let big: Promise<StudyResults> | null = null;
    const bigRun = () => (big ??= engine(B, 288, cluster).then((run) => run(units)));
    const cases: [string, string[], EngineStat[], 'intention-to-diagnose' | 'exclude'][] = [
      [
        'intention-to-diagnose: both products and ΔAUC',
        [],
        [
          ...ENGINE_STATS('intention-to-diagnose', 0),
          ...ENGINE_STATS('intention-to-diagnose', 1),
          PAIR_STAT('intention-to-diagnose'),
        ],
        'intention-to-diagnose',
      ],
      ['exclusion: Product A', ['Product A'], ENGINE_STATS('exclude', 0), 'exclude'],
      ['exclusion: Product B', ['Product B'], ENGINE_STATS('exclude', 1), 'exclude'],
      ['exclusion: ΔAUC', ['Product A', 'Product B'], [PAIR_STAT('exclude')], 'exclude'],
    ];
    for (const [title, products, stats, rule] of cases) {
      it(`resampling by ${cluster}, ${title}`, async () => {
        const got = await bigRun();
        const one = await engine(1, 1, cluster, rule);
        const kept = keep(units, rule, products);
        const exact = plugIn(kept, key, (draw) =>
          stats.map((s) => num(s.read(one(draw)).estimate))
        );
        stats.forEach((s, i) => {
          const b = s.read(got).boot;
          expect(b.resampled).toBe(cluster);
          expect(b.clusters).toBe(groups(kept, key).length);
          expectBoot(exact[i]!, b);
        });
        if (rule === 'intention-to-diagnose') {
          // ΔAUC p against 0: within 6 binomial standard errors of each tail share (12 for the two-sided p).
          const d = PAIR_STAT(rule).read(got).boot;
          const p = exact[stats.length - 1]!.pValue(0);
          expect(Math.abs(d.pValue! - p)).toBeLessThanOrEqual(
            12 * Math.sqrt((p * (1 - p)) / d.validDraws) + 1 / d.validDraws
          );
        }
      });
    }
  }
});

// ---------------------------------------------------------------------------
// PPV and NPV, in the study and at declared prevalences (#288 E10, src/lib/results/predictive.ts)
// ---------------------------------------------------------------------------

const E10_PREVALENCES: DeclaredPrevalence[] = [
  { label: 'screening', value: 0.08, source: 'Registry' },
  { label: 'referral', value: 0.3, source: 'Audit' },
];
type PredictiveRead = (
  pv: NonNullable<StudyResults['products'][number]['analyses'][number]['predictive']>
) => { estimate: number | null; boot: BootstrapInterval };
const PREDICTIVE_STATS: [string, PredictiveRead][] = [
  ['PPV in the study', (pv) => ({ estimate: pv.ppv.estimate, boot: pv.ppv.bootstrap })],
  ['NPV in the study', (pv) => ({ estimate: pv.npv.estimate, boot: pv.npv.bootstrap })],
  ...E10_PREVALENCES.flatMap((d, i): [string, PredictiveRead][] => [
    [`PPV at ${d.value}`, (pv) => ({ estimate: pv.declared[i]!.ppv.estimate, boot: pv.declared[i]!.ppv.bootstrap })],
    [`NPV at ${d.value}`, (pv) => ({ estimate: pv.declared[i]!.npv.estimate, boot: pv.declared[i]!.npv.bootstrap })],
  ]),
];

describe('PPV and NPV (E10) against the exhaustive reference', () => {
  const B = 20_000;
  for (const cluster of ['patient', 'unit'] as const) {
    const units =
      cluster === 'patient'
        ? ENGINE_UNITS
        : ENGINE_UNITS.filter((u) =>
            ['e001', 'e002', 'e003', 'e004', 'e006', 'e008'].includes(u.unitId)
          );
    const key = cluster === 'patient' ? (u: EvalUnit) => u.clusterId : (u: EvalUnit) => u.unitId;
    for (const rule of ['intention-to-diagnose', 'exclude'] as const) {
      it(`yes/no plan, both products, resampling by ${cluster}, ${rule}: the study's PPV and NPV, and each resample's Se and Sp transformed at each declared prevalence`, async () => {
        const got = (await engine(B, 288, cluster, rule, E10_PREVALENCES))(units);
        const one = await engine(1, 1, cluster, rule, E10_PREVALENCES);
        for (const [product, name] of [
          [0, 'Product A'],
          [1, 'Product B'],
        ] as const) {
          const kept = keep(units, rule, [name]);
          const pvOf = (r: StudyResults) => r.products[product]!.analyses[0]!.predictive!;
          const exact = plugIn(kept, key, (draw) =>
            PREDICTIVE_STATS.map(([, read]) => num(read(pvOf(one(draw))).estimate))
          );
          PREDICTIVE_STATS.forEach(([label, read], i) => {
            const b = read(pvOf(got)).boot;
            expect(b.resampled, label).toBe(cluster);
            expect(b.clusters, label).toBe(groups(kept, key).length);
            expectBoot(exact[i]!, b);
          });
        }
        // Each lists every resample through the engine and runs B = 20 000: a few seconds alone, more in the full suite.
      }, 60_000);
    }
  }
});

// ---------------------------------------------------------------------------
// H1 detection metrics (src/lib/results/detection.ts)
// ---------------------------------------------------------------------------

const DET_UNITS = JSON.parse(
  readFileSync(join(__dirname, 'fixtures', 'detection-metrics', 'units.json'), 'utf8')
) as EvalUnit[];

function detectionPlan(B: number, seed: number, cluster: 'patient' | 'unit'): AnalysisPlan {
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
    detection: {
      tissue: { source: 'tissue-model', modelSha256: h('b'), modelThreshold: 0.5 },
      areaMm2: 1,
      froc: { fpAxis: 'per-slide', rates: [0.25, 0.5, 1, 2, 4, 8], reader: 'linear' },
      counts: { scale: 'linear', normalise: 'count' },
    },
    bootstrap: { resamples: B, seed, cluster },
    alpha: ALPHA,
  };
}

const DET_STATS: [
  string,
  (a: DetectionAnalysis) => { estimate: number | null; boot: BootstrapInterval },
][] = [
  [
    'finding sensitivity',
    (a) => ({ estimate: a.findingSensitivity.estimate, boot: a.findingSensitivity.bootstrap }),
  ],
  [
    'false positives per slide',
    (a) => ({
      estimate: a.falsePositivesPerSlide.estimate,
      boot: a.falsePositivesPerSlide.bootstrap,
    }),
  ],
  [
    'false positives per mm²',
    (a) => ({
      estimate: a.falsePositivesPerArea!.estimate,
      boot: a.falsePositivesPerArea!.bootstrap,
    }),
  ],
  ['FROC score', (a) => ({ estimate: a.froc!.score, boot: a.froc!.bootstrap })],
  [
    'Bland-Altman bias',
    (a) => ({ estimate: a.counts!.bias.estimate, boot: a.counts!.bias.bootstrap }),
  ],
  [
    'lower limit of agreement',
    (a) => ({ estimate: a.counts!.loaLow.estimate, boot: a.counts!.loaLow.bootstrap }),
  ],
  [
    'upper limit of agreement',
    (a) => ({ estimate: a.counts!.loaHigh.estimate, boot: a.counts!.loaHigh.bootstrap }),
  ],
  ['Lin’s CCC', (a) => ({ estimate: a.counts!.ccc.estimate, boot: a.counts!.ccc.bootstrap })],
];

describe('H1 detection metrics against the exhaustive reference', () => {
  for (const cluster of ['patient', 'unit'] as const) {
    it(`every bootstrap interval, resampling by ${cluster}`, () => {
      // By patient: the 12 slides of patients 1 to 6 (one failed slide). By unit: 7 slides.
      const units =
        cluster === 'patient'
          ? DET_UNITS.filter((u) =>
              [
                'patient-01',
                'patient-02',
                'patient-03',
                'patient-04',
                'patient-05',
                'patient-06',
              ].includes(u.clusterId)
            )
          : DET_UNITS.filter((u) =>
              [
                'slide-001',
                'slide-002',
                'slide-003',
                'slide-004',
                'slide-005',
                'slide-006',
                'slide-007',
              ].includes(u.unitId)
            );
      const B = 20_000;
      const big = detectionResults(detectionPlan(B, 288, cluster), units)!.products[0]!;
      const onePlan = detectionPlan(1, 1, cluster);
      const key = cluster === 'patient' ? (u: EvalUnit) => u.clusterId : (u: EvalUnit) => u.unitId;
      const usable = units.filter(
        (u) =>
          u.reference.positive !== null &&
          !(u.reference.positive === true && u.reference.findings === undefined)
      );
      for (const [i, rule] of (['intention-to-diagnose', 'exclude'] as const).entries()) {
        const analysis = big.analyses[i]!;
        expect(analysis.failureRule).toBe(rule);
        const kept = rule === 'exclude' ? usable.filter((u) => u.scores['A'] !== null) : usable;
        const exact = plugIn(kept, key, (draw) => {
          // A resample of slides with no product finding at all has no analysis: every statistic is degenerate.
          const a = detectionResults(onePlan, draw)!.products[0]!.analyses[i];
          return DET_STATS.map(([, read]) => (a ? num(read(a).estimate) : NaN));
        });
        DET_STATS.forEach(([name, read], j) => {
          const got = read(analysis);
          expect(got.boot.clusters, name).toBe(groups(kept, key).length);
          expectBoot(exact[j]!, got.boot);
        });
      }
    });
  }
});

// ---------------------------------------------------------------------------
// Cell classes of an immunostain (#288 E5, src/lib/results/cell-classes.ts)
// ---------------------------------------------------------------------------

/** The made-up fixture of tests/fixtures/cell-classes: 7 slides of 5 patients, one with no product output. */
const CELL_UNITS = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'cell-classes', 'units.json'), 'utf8')) as EvalUnit[];

function cellPlan(B: number, seed: number, cluster: 'patient' | 'unit'): AnalysisPlan {
  const p = detectionPlan(B, seed, cluster);
  return {
    ...p,
    matching: { ...p.matching!, threshold: 4, mpp: { x: 0.5, y: 0.5, source: 'file' }, ignoreLabels: [] },
    detection: {
      ...p.detection!,
      froc: null,
      counts: null,
      cellClasses: {
        property: 'classification.name',
        values: { positive: ['Positive', 'Tumor: Positive'], negative: ['Negative'], excluded: ['Stroma', 'Lymphocyte'] },
        matching: 'class-blind',
        index: 'positive-of-positive-and-negative',
        primary: 'index-agreement',
      },
    },
  };
}

type CellStat = { name: string; index: boolean; read: (a: DetectionAnalysis) => { estimate: number | null; boot: BootstrapInterval } };
const CELL_STATS: CellStat[] = [
  ...[0, 1, 2].flatMap((k) =>
    (['sensitivity', 'ppv', 'falsePositives'] as const).map((m) => ({
      name: `${m} of class ${k}`,
      index: false,
      read: (a: DetectionAnalysis) => ({ estimate: a.classes!.byClass[k]![m].estimate, boot: a.classes!.byClass[k]![m].bootstrap }),
    })),
  ),
  { name: 'class agreement', index: false, read: (a) => ({ estimate: a.classes!.classAgreement!.estimate, boot: a.classes!.classAgreement!.bootstrap }) },
  ...(['bias', 'loaLow', 'loaHigh', 'ccc', 'icc'] as const).map((k) => ({
    name: `index ${k}`,
    index: true,
    read: (a: DetectionAnalysis) => ({ estimate: a.classes!.index.agreement[k].estimate, boot: a.classes!.index.agreement[k].bootstrap }),
  })),
];

describe('cell classes (E5) against the exhaustive reference', () => {
  for (const cluster of ['patient', 'unit'] as const) {
    it(`per-class detection, class agreement and the index agreement, both failure rules, resampling by ${cluster}`, () => {
      // 5 patients (126 multisets), or 7 slides (1716); the index resamples only the 6 slides with both indices.
      const B = 20_000;
      const big = detectionResults(cellPlan(B, 288, cluster), CELL_UNITS)!.products[0]!;
      const onePlan = cellPlan(1, 1, cluster);
      const key = cluster === 'patient' ? (u: EvalUnit) => u.clusterId : (u: EvalUnit) => u.unitId;
      const both = CELL_UNITS.filter((u) => u.scores['A'] !== null);
      for (const [i, rule] of (['intention-to-diagnose', 'exclude'] as const).entries()) {
        const analysis = big.analyses[i]!;
        expect(analysis.failureRule).toBe(rule);
        const kept = rule === 'exclude' ? both : CELL_UNITS;
        const stats = (draw: EvalUnit[]) => {
          const a = detectionResults(onePlan, draw)!.products[0]!.analyses[i];
          return CELL_STATS.map((s) => (a ? num(s.read(a).estimate) : NaN));
        };
        const exactKept = plugIn(kept, key, stats);
        const exactBoth = plugIn(both, key, stats);
        CELL_STATS.forEach((s, j) => {
          const got = s.read(analysis);
          expect(got.boot.resampled, s.name).toBe(cluster);
          expect(got.boot.clusters, s.name).toBe(groups(s.index ? both : kept, key).length);
          expectBoot((s.index ? exactBoth : exactKept)[j]!, got.boot);
        });
      }
    }, 120_000);
  }
});

// ---------------------------------------------------------------------------
// Scored endpoints on a continuous scale (#288 E2, src/lib/results/scored.ts)
// ---------------------------------------------------------------------------

/** The made-up Ki-67 table of tests/fixtures/continuous-agreement as slide units. */
const KI67_UNITS: EvalUnit[] = readFileSync(join(__dirname, 'fixtures', 'continuous-agreement', 'ki67.csv'), 'utf8')
  .trim()
  .split('\n')
  .slice(1)
  .map((l) => {
    const [slide, patient, ref, prod] = l.split(',');
    const v = (t: string | undefined) => (t === undefined || t === '' ? null : Number(t));
    return { unitId: slide!, clusterId: patient!, level: 'slide' as const, strata: {}, reference: { positive: null, score: v(ref) }, scores: { A: v(prod) } };
  });

async function scoredEngine(B: number, seed: number, cluster: 'patient' | 'unit', prevalences?: DeclaredPrevalence[]) {
  const p = draftPlan({
    title: 'Ki-67 in breast biopsies, local check',
    domain: 'pathology',
    intendedUse: 'Score Ki-67 in invasive breast carcinoma biopsies as the percent of positive tumour cells.',
    population: { description: 'Made-up biopsies', sites: ['site-1'] },
    products: [{ id: 'A', name: 'Product A', version: '1.0' }],
    productUnderTest: 'A',
  });
  const plan: AnalysisPlan = {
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
        differences: { kind: 'log', logOffset: 0.5 },
      },
      primaryCutoff: 1,
      region: { source: 'whole-slide', label: null, annotationSha256: null },
    },
    bootstrap: { resamples: B, seed, cluster },
    alpha: ALPHA,
    ...(prevalences ? { prevalences } : {}),
  };
  const data = buildDataFingerprint([file('cases', 'a'), file('reference', 'b'), file('output', 'c', 'A')]);
  const a = lockedAnalysis(await lockStudy(await createStudy(plan, { ...ctx, id: 'study_e2' }), data, ctx), ctx);
  return (units: readonly EvalUnit[]) => computeResults(a, units);
}

type ScoredStat = { name: string; read: (r: StudyResults) => { estimate: number | null; boot: BootstrapInterval } };
const SCORED_STATS: ScoredStat[] = [
  ...[0, 1].flatMap((cut) =>
    (['intention-to-diagnose', 'exclude'] as const).flatMap((rule) =>
      (['sensitivity', 'specificity', 'overallAgreement'] as const).map((k) => ({
        name: `${k} at cut-off ${cut}, ${rule}`,
        read: (r: StudyResults) => {
          const m = r.scored!.products[0]!.cutoffs.find((c) => c.index === cut)!.analyses.find((a) => a.failureRule === rule)![k];
          return { estimate: m.estimate, boot: m.bootstrap };
        },
      })),
    ),
  ),
  ...(['bias', 'loaLow', 'loaHigh', 'ccc', 'icc'] as const).map((k) => ({
    name: `${k} on the continuous scale`,
    read: (r: StudyResults) => {
      const c = r.scored!.products[0]!.continuous[k];
      return { estimate: c.estimate, boot: c.bootstrap };
    },
  })),
];

describe('scored endpoints (E2) against the exhaustive reference', () => {
  for (const cluster of ['patient', 'unit'] as const) {
    it(`every bootstrap interval at the cut-offs and on the continuous scale, resampling by ${cluster}`, async () => {
      // By patient: the 11 slides of 6 patients, one with no product score (462 multisets). By unit: 7 slides (1716).
      const units =
        cluster === 'patient'
          ? KI67_UNITS.filter((u) => ['P01', 'P02', 'P03', 'P06', 'P08', 'P14'].includes(u.clusterId))
          : KI67_UNITS.filter((u) => ['S01', 'S02', 'S03', 'S09', 'S11', 'S12', 'S20'].includes(u.unitId));
      const B = 20_000;
      const got = (await scoredEngine(B, 288, cluster))(units);
      const one = await scoredEngine(1, 1, cluster);
      const key = cluster === 'patient' ? (u: EvalUnit) => u.clusterId : (u: EvalUnit) => u.unitId;
      const withRef = units.filter((u) => u.reference.score !== null);
      const both = withRef.filter((u) => u.scores['A'] !== null);
      // Intention-to-diagnose resamples every slide with a reference; exclusion and the continuous
      // scale resample only the slides with both scores, so each is listed over its own clusters.
      const onBoth = (s: ScoredStat) => s.name.includes('continuous') || s.name.endsWith('exclude');
      const stats = (draw: EvalUnit[]) => {
        const r = one(draw);
        return SCORED_STATS.map((s) => num(s.read(r).estimate));
      };
      const exactAll = plugIn(withRef, key, stats);
      const exactBoth = plugIn(both, key, stats);
      SCORED_STATS.forEach((s, i) => {
        const b = s.read(got).boot;
        expect(b.resampled, s.name).toBe(cluster);
        expect(b.clusters, s.name).toBe(groups(onBoth(s) ? both : withRef, key).length);
        expectBoot((onBoth(s) ? exactBoth : exactAll)[i]!, b);
      });
    });
  }
});

describe('PPV and NPV at the cut-offs of a scored endpoint (E10) against the exhaustive reference', () => {
  for (const cluster of ['patient', 'unit'] as const) {
    it(`at both Ki-67 cut-offs, both failure rules, resampling by ${cluster}`, async () => {
      const units =
        cluster === 'patient'
          ? KI67_UNITS.filter((u) => ['P01', 'P02', 'P03', 'P06', 'P08', 'P14'].includes(u.clusterId))
          : KI67_UNITS.filter((u) => ['S01', 'S02', 'S03', 'S09', 'S11', 'S12', 'S20'].includes(u.unitId));
      const B = 20_000;
      const got = (await scoredEngine(B, 288, cluster, E10_PREVALENCES))(units);
      const one = await scoredEngine(1, 1, cluster, E10_PREVALENCES);
      const key = cluster === 'patient' ? (u: EvalUnit) => u.clusterId : (u: EvalUnit) => u.unitId;
      const withRef = units.filter((u) => u.reference.score !== null);
      const both = withRef.filter((u) => u.scores['A'] !== null);
      const stats = [0, 1].flatMap((cut) =>
        (['intention-to-diagnose', 'exclude'] as const).flatMap((rule) =>
          PREDICTIVE_STATS.map(([label, read]) => ({
            name: `${label} at cut-off ${cut}, ${rule}`,
            rule,
            read: (r: StudyResults) => read(r.scored!.products[0]!.cutoffs.find((c) => c.index === cut)!.analyses.find((a) => a.failureRule === rule)!.predictive!),
          })),
        ),
      );
      const all = (draw: EvalUnit[]) => {
        const r = one(draw);
        return stats.map((s) => num(s.read(r).estimate));
      };
      const exactAll = plugIn(withRef, key, all);
      const exactBoth = plugIn(both, key, all);
      stats.forEach((s, i) => {
        const b = s.read(got).boot;
        const kept = s.rule === 'exclude' ? both : withRef;
        expect(b.resampled, s.name).toBe(cluster);
        expect(b.clusters, s.name).toBe(groups(kept, key).length);
        expectBoot((s.rule === 'exclude' ? exactBoth : exactAll)[i]!, b);
      });
    }, 60_000);
  }
});

// ---------------------------------------------------------------------------
// Scored endpoints on an ordinal scale (#288 E3)
// ---------------------------------------------------------------------------

const HER2_LEVELS = ['0', '1+', '2+', '3+'];
/** The made-up HER2 table of tests/fixtures/ordinal-agreement as slide units, grades as ranks. */
const HER2_UNITS: EvalUnit[] = readFileSync(join(__dirname, 'fixtures', 'ordinal-agreement', 'her2.csv'), 'utf8')
  .trim()
  .split('\n')
  .slice(1)
  .map((l) => {
    const [slide, patient, ref, prod] = l.split(',');
    const v = (t: string | undefined) => (t === undefined || t === '' ? null : HER2_LEVELS.indexOf(t));
    return { unitId: slide!, clusterId: patient!, level: 'slide' as const, strata: {}, reference: { positive: null, score: v(ref) }, scores: { A: v(prod) } };
  });

async function ordinalEngine(B: number, seed: number, cluster: 'patient' | 'unit', prevalences?: DeclaredPrevalence[]) {
  const p = draftPlan({
    title: 'HER2 in breast biopsies, local check',
    domain: 'pathology',
    intendedUse: 'Grade HER2 in invasive breast carcinoma biopsies.',
    population: { description: 'Made-up biopsies', sites: ['site-1'] },
    products: [{ id: 'A', name: 'Product A', version: '1.0' }],
    productUnderTest: 'A',
  });
  const plan: AnalysisPlan = {
    ...p,
    scoring: {
      marker: 'her2',
      antibody: { clone: '4B5' },
      platform: 'Automated stainer, laboratory protocol 4',
      tissue: 'Breast, invasive carcinoma, core biopsy',
      method: 'global',
      guideline: { id: 'asco-cap-her2', year: 2018 },
      scale: { kind: 'ordinal', levels: HER2_LEVELS, cutoffs: ['1+', '3+'], weights: 'quadratic' },
      primaryCutoff: 0,
      region: { source: 'whole-slide', label: null, annotationSha256: null },
    },
    bootstrap: { resamples: B, seed, cluster },
    alpha: ALPHA,
    ...(prevalences ? { prevalences } : {}),
  };
  const data = buildDataFingerprint([file('cases', 'a'), file('reference', 'b'), file('output', 'c', 'A')]);
  const a = lockedAnalysis(await lockStudy(await createStudy(plan, { ...ctx, id: 'study_e3' }), data, ctx), ctx);
  return (units: readonly EvalUnit[]) => computeResults(a, units);
}

const ORDINAL_STATS: ScoredStat[] = [
  ...SCORED_STATS.filter((s) => !s.name.includes('continuous')),
  ...(['exactAgreement', 'weighted', 'unweighted'] as const).map((k) => ({
    name: `${k} over all levels`,
    read: (r: StudyResults) => {
      const o = r.scored!.products[0]!.ordinal!;
      const m = o[k];
      return { estimate: m.estimate, boot: m.bootstrap };
    },
  })),
];

describe('ordinal scored endpoints (E3) against the exhaustive reference', () => {
  for (const cluster of ['patient', 'unit'] as const) {
    it(`every bootstrap interval at the cut-offs and of kappa, resampling by ${cluster}`, async () => {
      // By patient: the 10 slides of 6 patients, one with no product grade (462 multisets). By unit: 7 slides (1716).
      const units =
        cluster === 'patient'
          ? HER2_UNITS.filter((u) => ['P01', 'P03', 'P05', 'P06', 'P10', 'P12'].includes(u.clusterId))
          : HER2_UNITS.filter((u) => ['H01', 'H02', 'H04', 'H07', 'H09', 'H14', 'H17'].includes(u.unitId));
      const got = (await ordinalEngine(20_000, 288, cluster))(units);
      const one = await ordinalEngine(1, 1, cluster);
      const key = cluster === 'patient' ? (u: EvalUnit) => u.clusterId : (u: EvalUnit) => u.unitId;
      const withRef = units.filter((u) => u.reference.score !== null);
      const both = withRef.filter((u) => u.scores['A'] !== null);
      // Intention-to-diagnose resamples every slide with a reference grade; exclusion and the levels table
      // resample only the slides with both grades.
      const onBoth = (s: ScoredStat) => s.name.includes('over all levels') || s.name.endsWith('exclude');
      const stats = (draw: EvalUnit[]) => {
        const r = one(draw);
        return ORDINAL_STATS.map((s) => num(s.read(r).estimate));
      };
      const exactAll = plugIn(withRef, key, stats);
      const exactBoth = plugIn(both, key, stats);
      ORDINAL_STATS.forEach((s, i) => {
        const b = s.read(got).boot;
        expect(b.resampled, s.name).toBe(cluster);
        expect(b.clusters, s.name).toBe(groups(onBoth(s) ? both : withRef, key).length);
        expectBoot((onBoth(s) ? exactBoth : exactAll)[i]!, b);
      });
    });
  }
});

describe('PPV and NPV at the cut-offs of an ordinal scored endpoint (E10 on E3) against the exhaustive reference', () => {
  for (const cluster of ['patient', 'unit'] as const) {
    it(`at HER2 1+ and 3+, both failure rules, resampling by ${cluster}`, async () => {
      const units =
        cluster === 'patient'
          ? HER2_UNITS.filter((u) => ['P01', 'P03', 'P05', 'P06', 'P10', 'P12'].includes(u.clusterId))
          : HER2_UNITS.filter((u) => ['H01', 'H02', 'H04', 'H07', 'H09', 'H14', 'H17'].includes(u.unitId));
      const got = (await ordinalEngine(20_000, 288, cluster, E10_PREVALENCES))(units);
      const one = await ordinalEngine(1, 1, cluster, E10_PREVALENCES);
      const key = cluster === 'patient' ? (u: EvalUnit) => u.clusterId : (u: EvalUnit) => u.unitId;
      const withRef = units.filter((u) => u.reference.score !== null);
      const both = withRef.filter((u) => u.scores['A'] !== null);
      const stats = [0, 1].flatMap((cut) =>
        (['intention-to-diagnose', 'exclude'] as const).flatMap((rule) =>
          PREDICTIVE_STATS.map(([label, read]) => ({
            name: `${label} at cut-off ${cut}, ${rule}`,
            rule,
            read: (r: StudyResults) => read(r.scored!.products[0]!.cutoffs.find((c) => c.index === cut)!.analyses.find((a) => a.failureRule === rule)!.predictive!),
          })),
        ),
      );
      const all = (draw: EvalUnit[]) => {
        const r = one(draw);
        return stats.map((s) => num(s.read(r).estimate));
      };
      const exactAll = plugIn(withRef, key, all);
      const exactBoth = plugIn(both, key, all);
      stats.forEach((s, i) => {
        const b = s.read(got).boot;
        expect(b.resampled, s.name).toBe(cluster);
        expect(b.clusters, s.name).toBe(groups(s.rule === 'exclude' ? both : withRef, key).length);
        expectBoot((s.rule === 'exclude' ? exactBoth : exactAll)[i]!, b);
      });
    }, 60_000);
  }
});

// ---------------------------------------------------------------------------
// Readers against the product on a scored endpoint (#288 E4): the joint bootstrap
// ---------------------------------------------------------------------------

/** The made-up readers' tables of tests/fixtures/readers-scored as slide units (grades as ranks for HER2). */
function readerUnits(name: 'ki67' | 'her2'): EvalUnit[] {
  const v = (t: string | undefined) => (t === undefined || t === '' ? null : name === 'ki67' ? Number(t) : HER2_LEVELS.indexOf(t));
  return readFileSync(join(__dirname, 'fixtures', 'readers-scored', `${name}-readers.csv`), 'utf8')
    .trim()
    .split('\n')
    .slice(1)
    .map((l) => {
      const [slide, patient, ref, prod, r1, r2, r3] = l.split(',');
      return { unitId: slide!, clusterId: patient!, level: 'slide' as const, strata: {}, reference: { positive: null, score: v(ref) }, scores: { A: v(prod) }, readerScores: { R1: v(r1), R2: v(r2), R3: v(r3) } };
    });
}

async function readersEngine(name: 'ki67' | 'her2', B: number, seed: number, cluster: 'patient' | 'unit') {
  const p = draftPlan({
    title: 'Scores with readers, local check',
    domain: 'pathology',
    intendedUse: 'Score an immunostain on biopsies.',
    population: { description: 'Made-up biopsies', sites: ['site-1'] },
    products: [{ id: 'A', name: 'Product A', version: '1.0' }],
    productUnderTest: 'A',
  });
  const readers = { readers: [1, 2, 3].map((n) => ({ id: `R${n}`, name: `Reader ${n}` })) };
  const common = {
    platform: 'Automated stainer, laboratory protocol 4',
    tissue: 'Breast, invasive carcinoma, core biopsy',
    method: 'global' as const,
    region: { source: 'whole-slide' as const, label: null, annotationSha256: null },
  };
  const plan: AnalysisPlan = {
    ...p,
    scoring:
      name === 'ki67'
        ? {
            ...common,
            marker: 'ki67',
            antibody: { clone: 'MIB-1' },
            guideline: { id: 'ikwg-ki67', year: 2021 },
            scale: { kind: 'continuous', measure: 'percent-positive-cells', min: 0, max: 100, cutoffs: [{ value: 5, equalGoes: 'lower' }, { value: 30, equalGoes: 'upper' }], differences: { kind: 'absolute', logOffset: null } },
            primaryCutoff: 1,
            readers: { ...readers, comparison: 'ccc' },
          }
        : {
            ...common,
            marker: 'her2',
            antibody: { clone: '4B5' },
            guideline: { id: 'asco-cap-her2', year: 2018 },
            scale: { kind: 'ordinal', levels: HER2_LEVELS, cutoffs: ['1+', '3+'], weights: 'quadratic' },
            primaryCutoff: 0,
            readers: { ...readers, comparison: 'weighted-kappa' },
          },
    bootstrap: { resamples: B, seed, cluster },
    alpha: ALPHA,
  };
  const data = buildDataFingerprint([file('cases', 'a'), file('reference', 'b'), file('output', 'c', 'A')]);
  const a = lockedAnalysis(await lockStudy(await createStudy(plan, { ...ctx, id: 'study_e4' }), data, ctx), ctx);
  return (units: readonly EvalUnit[]) => computeResults(a, units);
}

describe('readers against the product (E4): the joint bootstrap against the exhaustive reference', () => {
  const sets: ['ki67' | 'her2', string[], string[]][] = [
    ['ki67', ['P06', 'P07', 'P08', 'P09', 'P10', 'P11'], ['S08', 'S09', 'S10', 'S11', 'S12', 'S13', 'S14']],
    ['her2', ['P01', 'P03', 'P05', 'P06', 'P10', 'P16'], ['H01', 'H02', 'H04', 'H07', 'H09', 'H14', 'H21']],
  ];
  for (const [name, patients, slides] of sets) {
    for (const cluster of ['patient', 'unit'] as const) {
      it(`${name}: product − readers’ mean at the primary cut-off and for the pre-specified statistic, resampling by ${cluster}`, async () => {
        // The product and every reader drawn together: one multiset of patients (or slides) for all of them.
        const units = readerUnits(name).filter((u) => (cluster === 'patient' ? patients.includes(u.clusterId) : slides.includes(u.unitId)));
        const got = (await readersEngine(name, 20_000, 288, cluster))(units);
        const one = await readersEngine(name, 1, 1, cluster);
        const key = cluster === 'patient' ? (u: EvalUnit) => u.clusterId : (u: EvalUnit) => u.unitId;
        const common = units.filter((u) => u.reference.score !== null && u.scores['A'] !== null && Object.values(u.readerScores!).every((x) => x !== null));
        const exact = plugIn(common, key, (draw) => one(draw).scored!.readers!.comparisons.map((c) => num(c.difference)));
        const cs = got.scored!.readers!.comparisons;
        expect(cs).toHaveLength(3);
        cs.forEach((c, i) => {
          expect(c.bootstrap.resampled, c.measure).toBe(cluster);
          expect(c.bootstrap.clusters, c.measure).toBe(groups(common, key).length);
          expectBoot(exact[i]!, c.bootstrap);
        });
        // The whole engine runs per multiset and at B = 20 000 (every reader's own bootstraps too): longer than the default 5 s.
      }, 120_000);
    }
  }
});

// ---------------------------------------------------------------------------
// Evaluate's comparison statistics (stats/paired-tests.ts, used by eval/compare-records.ts,
// eval/decision.ts, stats/paired-t.ts and the benchmark stats panel)
// ---------------------------------------------------------------------------

describe('paired-difference bootstraps against the exhaustive reference', () => {
  const d = [0.12, -0.05, 0.31, 0.02, 0.18, -0.11, 0.07];
  const B = 50_000;

  it('bootstrapDiffCI: case bootstrap of a mean difference (7 cases, 1716 multisets)', () => {
    const e = exhaustiveBootstrap([7], ([c]) => c!.reduce((s, k, i) => s + k * d[i]!, 0) / 7);
    const r = bootstrapDiffCI(d, ALPHA, { samples: B, seed: 42 });
    expectLimits(e, r.ciLow, r.ciHigh, B);
    const p = e.pValue(0);
    expect(Math.abs(r.pValue - p)).toBeLessThanOrEqual(12 * Math.sqrt((p * (1 - p)) / B));
    // The rule, exactly: the same draws (the same generator, in the same order), nearest rank.
    const rng = mulberry32(42);
    const means = Array.from({ length: 2000 }, () => {
      let s = 0;
      for (let i = 0; i < d.length; i++) s += d[(rng() * d.length) | 0]!;
      return s / d.length;
    }).sort((a, b) => a - b);
    const small = bootstrapDiffCI(d, ALPHA, { samples: 2000, seed: 42 });
    expect([small.ciLow, small.ciHigh]).toEqual([
      nearestRank(means, 0.025),
      nearestRank(means, 0.975),
    ]);
  });

  it('pairedClusterBootstrap: patient bootstrap of the pooled mean difference (6 patients)', () => {
    const dd = [0.12, -0.05, 0.31, 0.02, 0.18, -0.11, 0.07, 0.25, -0.02, 0.04];
    const cl = ['a', 'a', 'b', 'c', 'c', 'c', 'd', 'e', 'f', 'f'];
    const gs = groups(
      dd.map((v, i) => ({ v, c: cl[i]! })),
      (x) => x.c
    );
    const e = exhaustiveBootstrap([gs.length], ([c]) => {
      let s = 0;
      let n = 0;
      gs.forEach((g, i) => {
        for (const x of g) s += c![i]! * x.v;
        n += c![i]! * g.length;
      });
      return s / n;
    });
    const r = pairedClusterBootstrap(dd, cl, ALPHA, { samples: B, seed: 9 });
    expect(r.clusters).toBe(6);
    expectLimits(e, r.ciLow, r.ciHigh, B);
    const p = e.pValue(0);
    expect(Math.abs(r.pValue - p)).toBeLessThanOrEqual(12 * Math.sqrt((p * (1 - p)) / B));
  });
});

// ---------------------------------------------------------------------------
// Agreement: Readers vs AI against the readers' consensus (agreement/reader-band.ts), BCa
// ---------------------------------------------------------------------------

describe('Readers vs AI bootstrap (percentile and BCa) against the exhaustive reference', () => {
  // 7 cases, 3 readers and the AI. The reference of reader j is the majority of the other two (none on a tie).
  const readers = ['R1', 'R2', 'R3'];
  const values = [
    ['present', 'present', 'absent'],
    ['absent', 'absent', 'absent'],
    ['present', 'absent', 'present'],
    ['present', 'present', 'present'],
    ['absent', 'present', 'absent'],
    ['absent', 'absent', 'present'],
    ['present', 'present', 'absent'],
  ];
  const ai = ['present', 'absent', 'absent', 'present', 'present', 'absent', 'absent'];
  const n = values.length;
  // δ per case and reader (AI right − reader right), or null when not judged; computed here from the reads.
  const delta = values.map((row, i) =>
    row.map((r, j) => {
      const ref = majorityRead(row.filter((_, o) => o !== j));
      return ref === null ? null : (ai[i] === ref ? 1 : 0) - (r === ref ? 1 : 0);
    })
  );
  const stat = (c: readonly number[]) => {
    let s = 0;
    let m = 0;
    for (let j = 0; j < readers.length; j++) {
      let sum = 0;
      let cnt = 0;
      for (let i = 0; i < n; i++) {
        const v = delta[i]![j];
        if (v === null || v === undefined) continue;
        sum += c[i]! * v;
        cnt += c[i]!;
      }
      if (cnt > 0) {
        s += sum / cnt;
        m++;
      }
    }
    return m ? s / m : NaN;
  };
  const e = exhaustiveBootstrap([n], ([c]) => stat(c!));
  const observed = stat(new Array<number>(n).fill(1));
  const jack = Array.from({ length: n }, (_, i) =>
    stat(Array.from({ length: n }, (_, k) => (k === i ? 0 : 1)))
  ).filter(Number.isFinite);
  const B = 100_000;
  const input = { readers, values, ai };

  it('percentile interval', () => {
    const r = readersVsAi(input, { samples: B, seed: 3, interval: 'percentile' }).difference!;
    expect(r.method).toBe('bootstrap');
    expect(r.mean).toBeCloseTo(observed, 15);
    expectLimits(e, r.low, r.high, B - Math.round(e.degenerateShare * B));
  });

  it('BCa interval: the ideal bias correction (ties weighted ½) and the case-jackknife acceleration', () => {
    const r = readersVsAi(input, { samples: B, seed: 3 }).difference!;
    const ideal = e.bcaLevels(observed, jack, LEVELS, 'mid');
    // The run estimates P(T* < θ̂) + ½ P(T* = θ̂) from its draws: carry 6 standard errors of that share into the levels.
    const b = e.below(observed);
    const share = b.less + 0.5 * b.equal;
    const se = 6 * Math.sqrt((share * (1 - share)) / B);
    const levelsAt = (sh: number) => LEVELS.map((al) => bcaLevel(normalQuantile(sh), ideal.a, al));
    const lo = levelsAt(share - se);
    const hi = levelsAt(share + se);
    [r.low, r.high].forEach((v, i) => {
      const w = e.window(
        ideal.levels[i]!,
        mcTolerance(ideal.levels[i]!, B) + Math.abs(hi[i]! - lo[i]!)
      );
      expect(v).toBeGreaterThanOrEqual(w.low - 1e-12);
      expect(v).toBeLessThanOrEqual(w.high + 1e-12);
      if (w.exact) expect(v).toBeCloseTo(e.quantile(ideal.levels[i]!), 12);
    });
  });
});

// ---------------------------------------------------------------------------
// Benchmark report: the median interval and the rank figure
// ---------------------------------------------------------------------------

describe('benchmark bootstraps against the exhaustive reference', () => {
  it('bootstrapMedianCI: percentile interval of a median, read at floor(0.025(B − 1)) and ceil(0.975(B − 1))', () => {
    const d = [0.4, 1.1, 1.9, 2.2, 3.5, 4.8, 7.0];
    const med = (xs: number[]) => {
      xs.sort((a, b) => a - b);
      const m = xs.length >> 1;
      return xs.length % 2 ? xs[m]! : (xs[m - 1]! + xs[m]!) / 2;
    };
    const e = exhaustiveBootstrap([7], ([c]) => med(expand(d, c!)));
    const B = 50_000;
    const [lo, hi] = bootstrapMedianCI(d, B, 1);
    expectLimits(e, lo, hi, B);
    // The rule, exactly: the same draws, floor and ceil of p · (B − 1).
    const rnd = mulberry32(1);
    const stats = Array.from({ length: 2001 }, () =>
      med(Array.from(d, () => d[Math.floor(rnd() * d.length)]!))
    ).sort((a, b) => a - b);
    expect(bootstrapMedianCI(d, 2001, 1)).toEqual([
      stats[Math.floor(0.025 * 2000)],
      stats[Math.ceil(0.975 * 2000)],
    ]);
  });

  it('bootstrapRanks: the 2.5% and 97.5% points of each model’s rank (type 7 between draws)', () => {
    // 6 cases × 3 models, right (1) or wrong (0), so the sums are whole numbers and ties are exact.
    const values = [
      [1, 1, 0],
      [1, 0, 0],
      [0, 1, 1],
      [1, 1, 0],
      [1, 0, 1],
      [0, 1, 0],
    ];
    const ranks = (c: readonly number[]) => {
      const sums = [0, 1, 2].map((j) => values.reduce((s, row, i) => s + c[i]! * row[j]!, 0));
      // Average ranks, 1 = the highest sum.
      return sums.map(
        (v) => 1 + sums.filter((w) => w > v).length + (sums.filter((w) => w === v).length - 1) / 2
      );
    };
    const exact = exhaustiveBootstrapMany([6], ([c]) => ranks(c!));
    const B = 50_000;
    const r = bootstrapRanks(values, true, B, 4);
    expect(r.observed).toEqual(ranks([1, 1, 1, 1, 1, 1]));
    exact.forEach((e, j) => expectLimits(e, r.lo[j]!, r.hi[j]!, B));
  });
});

// ---------------------------------------------------------------------------
// Slide-QC flags (#288 E7, src/lib/results/slide-qc.ts): per slide, and per tile clustered by slide
// ---------------------------------------------------------------------------

const qt = (x: number, y: number, ...flags: string[]): QcAssessed => ({ tile: { x, y }, flags });
/**
 * Seven slides of five patients, two to three tiles each. On s7 the product
 * has no line for one tile (left out of the tile level). Every class has
 * reference-flagged, unflagged and product-flagged units at both levels.
 */
const QC_UNITS: EvalUnit[] = [
  ['s1', 'P1', [qt(0, 0, 'blur'), qt(16, 0), qt(0, 16, 'fold')], [qt(0, 0, 'blur'), qt(16, 0, 'fold'), qt(0, 16, 'fold')], true, 0.8],
  ['s2', 'P1', [qt(0, 0), qt(16, 0, 'blur')], [qt(0, 0), qt(16, 0)], false, 0.3],
  ['s3', 'P2', [qt(0, 0, 'fold'), qt(16, 0), qt(0, 16)], [qt(0, 0), qt(16, 0, 'blur'), qt(0, 16)], true, 0.4],
  ['s4', 'P3', [qt(0, 0), qt(16, 0)], [qt(0, 0), qt(16, 0)], false, 0.6],
  ['s5', 'P3', [qt(0, 0, 'blur'), qt(16, 0, 'fold')], [qt(0, 0, 'blur'), qt(16, 0, 'fold')], true, 0.9],
  ['s6', 'P4', [qt(0, 0)], [qt(0, 0, 'blur')], false, 0.1],
  ['s7', 'P5', [qt(0, 0), qt(16, 0)], [qt(0, 0)], true, 0.7],
].map(([unitId, clusterId, ref, out, positive, score]) => ({
  unitId: unitId as string,
  clusterId: clusterId as string,
  level: 'slide' as const,
  strata: {},
  reference: { positive: positive as boolean },
  scores: { A: score as number },
  slideQc: { reference: ref as QcAssessed[], products: { Q: out as QcAssessed[] } },
}));

async function qcEngine(B: number, seed: number, cluster: 'patient' | 'unit') {
  const p = draftPlan({
    title: 'Slide QC',
    domain: 'pathology',
    intendedUse: 'Detect tumour on H&E slides.',
    population: { description: 'Made-up', sites: ['site-1'] },
    products: [{ id: 'A', name: 'Product A', version: '1.0' }],
    productUnderTest: 'A',
  });
  const plan: AnalysisPlan = {
    ...p,
    thresholds: [{ productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' }],
    failureHandling: { ...p.failureHandling, sensitivityAnalysis: 'none' },
    bootstrap: { resamples: B, seed, cluster },
    slideQc: {
      products: [{ id: 'Q', name: 'QC product Q', version: '1' }],
      flagClasses: ['blur', 'fold'],
      unit: 'tile',
      tileSizePx: 16,
      reference: { description: 'Consensus' },
      mainEndpoint: { primary: 'all-slides' },
    },
  };
  const data = buildDataFingerprint([file('slide-manifest', 'a'), file('reference', 'b'), file('output', 'c', 'A'), file('qc-reference', 'd'), file('qc-output', 'e', 'Q')], []);
  const s = await lockStudy(await createStudy(plan, { ...ctx, id: 'study_e7' }), data, ctx);
  const a = lockedAnalysis(s, ctx);
  return (units: readonly EvalUnit[]) => computeResults(a, units);
}

type QcStat = { name: string; read: (r: StudyResults) => { estimate: number | null; boot: BootstrapInterval } };
const QC_STATS = (level: 0 | 1): QcStat[] =>
  [0, 1, 2].flatMap((k) =>
    (['sensitivity', 'specificity', 'ppv'] as const).map((m) => ({
      name: `${level === 0 ? 'slide' : 'tile'} ${['any', 'blur', 'fold'][k]} ${m}`,
      read: (r: StudyResults) => {
        const x = r.slideQc!.products[0]!.levels[level]!.classes[k]![m];
        return { estimate: x.estimate, boot: x.bootstrap };
      },
    })),
  );

describe('slide-QC flags (E7) against the exhaustive reference', () => {
  const B = 20_000;
  it('per tile, the tiles of a slide resampled together (7 slides, 1716 multisets)', async () => {
    const got = (await qcEngine(B, 288, 'patient'))(QC_UNITS);
    const one = await qcEngine(1, 1, 'patient');
    const stats = QC_STATS(1);
    // Every estimate is defined on the data as observed.
    for (const s of stats) expect(s.read(got).estimate, s.name).not.toBeNull();
    const exact = plugIn(QC_UNITS, (u) => u.unitId, (draw) => stats.map((s) => num(s.read(one(draw)).estimate)));
    stats.forEach((s, i) => {
      const b = s.read(got).boot;
      expect(b.resampled, s.name).toBe('slide');
      expect(b.clusters, s.name).toBe(7);
      expectBoot(exact[i]!, b);
    });
  }, 60_000);

  for (const cluster of ['patient', 'unit'] as const) {
    it(`per slide, resampling by ${cluster} (${cluster === 'patient' ? '5 patients, 126' : '7 slides, 1716'} multisets)`, async () => {
      const got = (await qcEngine(B, 288, cluster))(QC_UNITS);
      const one = await qcEngine(1, 1, cluster);
      const stats = QC_STATS(0);
      for (const s of stats) expect(s.read(got).estimate, s.name).not.toBeNull();
      const key = cluster === 'patient' ? (u: EvalUnit) => u.clusterId : (u: EvalUnit) => u.unitId;
      const exact = plugIn(QC_UNITS, key, (draw) => stats.map((s) => num(s.read(one(draw)).estimate)));
      stats.forEach((s, i) => {
        const b = s.read(got).boot;
        expect(b.resampled, s.name).toBe(cluster);
        expect(b.clusters, s.name).toBe(groups(QC_UNITS, key).length);
        expectBoot(exact[i]!, b);
      });
    }, 60_000);
  }
});
