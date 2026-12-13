import { describe, expect, it } from 'vitest';
import {
  friedmanTest,
  pairwiseWilcoxonHolm,
  mannWhitneyU,
  nemenyiCriticalDifference,
  chi2Sf,
} from '../src/lib/stats/multi-model';
import { holmAdjust } from '../src/lib/stats/paired-t';

// Ported from the released line (v0.16.2, tests/multi-model.test.ts).
// Made-up scores on a tiny matrix: the reference values below are what SciPy returns
// for exactly these numbers (recomputed with SciPy 1.18.1 when this was ported).
// cases × models (higher = better).
const M = [
  [0.95, 0.93, 0.9, 0.96],
  [0.91, 0.92, 0.85, 0.94],
  [0.88, 0.9, 0.8, 0.91],
  [0.96, 0.95, 0.93, 0.97],
  [0.9, 0.87, 0.86, 0.93],
  [0.93, 0.93, 0.88, 0.95],
  [0.85, 0.86, 0.79, 0.9],
];

describe('multi-model statistics (SciPy-pinned)', () => {
  it('chi2 survival function = scipy.stats.chi2.sf', () => {
    expect(chi2Sf(3.841458820694124, 1)).toBeCloseTo(0.05, 8);
    // scipy.stats.chi2.sf(19.173913043478265, 3)
    expect(chi2Sf(19.173913043478265, 3)).toBeCloseTo(0.00025166923780174573, 10);
  });

  it('Friedman χ² with tie correction = scipy.stats.friedmanchisquare(*M.T)', () => {
    const r = friedmanTest(M);
    expect(r.statistic).toBeCloseTo(19.173913043478265, 9);
    expect(r.pValue).toBeCloseTo(0.00025166923780174573, 10);
    expect(r.df).toBe(3);
    // mean ranks, 1 = best (higher score)
    expect(r.meanRanks).toEqual([2.5, 2.5, 4, 1]);
  });

  it('Friedman ranks lower-is-better metrics the other way round', () => {
    const r = friedmanTest(M, false);
    expect(r.statistic).toBeCloseTo(19.173913043478265, 9);
    expect(r.meanRanks).toEqual([2.5, 2.5, 1, 4]);
  });

  it('Holm step-down adjustment = R p.adjust(c(0.01, 0.04, 0.03, 0.5), "holm")', () => {
    // R: 0.04 0.09 0.09 0.50 (Holm 1979; monotone, capped at 1).
    const adj = holmAdjust([0.01, 0.04, 0.03, 0.5]);
    [0.04, 0.09, 0.09, 0.5].forEach((v, i) => expect(adj[i]).toBeCloseTo(v, 12));
    expect(holmAdjust([0.9, 0.8])).toEqual([1, 1]);
  });

  it('pairwise Wilcoxon = scipy.stats.wilcoxon(d, correction=True, method="approx") and is Holm-adjusted', () => {
    const pw = pairwiseWilcoxonHolm(M, ['a', 'b', 'c', 'd']);
    expect(pw).toHaveLength(6);
    const ac = pw.find((p) => p.a === 'a' && p.b === 'c')!;
    expect(ac.pRaw).toBeCloseTo(0.022494271222449652, 6); // repo erf ≈1e-7
    expect(ac.meanDiff).toBeCloseTo((0.95 + 0.91 + 0.88 + 0.96 + 0.9 + 0.93 + 0.85 - (0.9 + 0.85 + 0.8 + 0.93 + 0.86 + 0.88 + 0.79)) / 7, 10);
    for (const p of pw) expect(p.pHolm).toBeGreaterThanOrEqual(p.pRaw);
    const adj = holmAdjust(pw.map((p) => p.pRaw));
    pw.forEach((p, i) => expect(p.pHolm).toBe(adj[i]));
  });

  it('a pair with no difference on any case has p = 1 instead of throwing', () => {
    const pw = pairwiseWilcoxonHolm(
      [
        [1, 1, 0],
        [2, 2, 1],
      ],
      ['x', 'y', 'z']
    );
    expect(pw.find((p) => p.a === 'x' && p.b === 'y')!.pRaw).toBe(1);
  });

  it('a pair whose signed-rank z is 0 gets p = 1, never above (the Holm step rejects p > 1)', () => {
    // One non-zero difference: T = 0, mean 0.5, continuity 0.5 → z = 0; erf(0) ≈ 1e-9 would give p = 1.000000001.
    const pw = pairwiseWilcoxonHolm(
      [
        [0.91, 0.91],
        [0.8, 0.85],
      ],
      ['a', 'b']
    );
    expect(pw[0]!.pRaw).toBe(1);
    expect(pw[0]!.pHolm).toBe(1);
  });

  it('Mann-Whitney U = scipy.stats.mannwhitneyu(a, b, alternative="two-sided", method="asymptotic", use_continuity=True)', () => {
    const a = [0.95, 0.91, 0.88, 0.96, 0.9, 0.93, 0.85];
    const b = [0.8, 0.85, 0.83, 0.9, 0.78, 0.88, 0.84, 0.86];
    const r = mannWhitneyU(a, b);
    expect(r.statistic).toBeCloseTo(50.5, 9);
    expect(r.pValue).toBeCloseTo(0.010684474670695589, 6);
    expect(r.medianA).toBeCloseTo(0.91, 9);
    // rank-biserial r = 2U/(n1 n2) − 1
    expect(r.effectSize).toBeCloseTo((2 * 50.5) / 56 - 1, 12);
  });

  it('Mann-Whitney p is exactly 1 when |U − μ| < 0.5 (scipy parity)', () => {
    expect(mannWhitneyU([2, 5], [1, 3, 4, 6]).pValue).toBe(1);
    expect(mannWhitneyU([1, 2, 3], [1.5, 2.5]).pValue).toBe(1);
  });

  it('Nemenyi critical difference (Demšar 2006)', () => {
    // k=4, N=7: q0.05 = 2.569 → CD = 2.569*sqrt(4*5/(6*7))
    expect(nemenyiCriticalDifference(4, 7)).toBeCloseTo(2.569 * Math.sqrt(20 / 42), 6);
    // Demšar (2006), JMLR 7:1-30, section 3.2.2 worked example: four classifiers on
    // 14 data sets, CD = 2.569 · sqrt(4·5 / (6·14)) = 1.25.
    expect(nemenyiCriticalDifference(4, 14)).toBeCloseTo(1.25, 2);
    // Table 5a values q0.05 / √2 for k = 2..10 equal
    // scipy.stats.studentized_range.ppf(0.95, k, inf) / sqrt(2) to three decimals.
    const scipyQ = [1.9599639845400534, 2.343700586378409, 2.569031772546482, 2.7277743708703763, 2.8497054196100016, 2.9483200175296744, 3.030878449614413, 3.1017303413033805, 3.163683577053373];
    scipyQ.forEach((q, i) => {
      const k = i + 2;
      const n = 10;
      expect(nemenyiCriticalDifference(k, n)).toBeCloseTo(q * Math.sqrt((k * (k + 1)) / (6 * n)), 2);
    });
    expect(() => nemenyiCriticalDifference(11, 7)).toThrow();
  });

  it('rejects ragged input and NaNs', () => {
    expect(() => friedmanTest([[1, 2], [1]])).toThrow();
    expect(() => friedmanTest([[1, NaN, 2]])).toThrow();
  });
});
