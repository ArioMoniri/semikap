import { describe, expect, it } from 'vitest';
import {
  friedmanTest,
  pairwiseWilcoxonHolm,
  mannWhitneyU,
  nemenyiCriticalDifference,
  chi2Sf,
  signedRankTest,
  imanDavenport,
  friedmanExactP,
} from '../src/lib/stats/multi-model';
import { wilcoxonSignedRank } from '../src/lib/stats/paired-tests';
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
    expect(ac.pRaw).toBeCloseTo(0.022494271222449652, 10); // tied |d|: normal approximation
    expect(ac.method).toBe('normal');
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
    // One non-zero difference: T = 0, mean 0.5, continuity 0.5 → z = 0. The old A&S erf(0) ≈ 1e-9 gave
    // p = 1.000000001 here; ../src/lib/stats/normal now gives erfc(0) = 1 exactly, and p is also capped at 1.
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

describe('exact tests for small samples without ties (as R and SciPy)', () => {
  // Made-up differences with no ties and no zeros.
  const d10 = [0.013, -0.021, 0.034, 0.002, 0.051, 0.047, -0.008, 0.029, 0.066, 0.018];
  it('signed-rank: exact for n ≤ 25 = scipy.stats.wilcoxon(d, method="exact")', () => {
    const r = signedRankTest(d10);
    expect(r.method).toBe('exact');
    expect(r.pValue).toBeCloseTo(0.037109375, 12);
    const d25 = Array.from({ length: 25 }, (_, i) => (i + 1) * (i % 3 ? 1 : -1) * 0.001 + 0.0001 * i);
    expect(signedRankTest(d25)).toMatchObject({ method: 'exact' });
    expect(signedRankTest(d25).pValue).toBeCloseTo(0.11993378400802612, 12);
    // Smallest exact p with n pairs is 2/2ⁿ: n = 7 → 0.015625.
    expect(signedRankTest([1, 2, 3, 4, 5, 6, 7]).pValue).toBeCloseTo(0.015625, 14);
  });
  it('signed-rank: ties, zeros or n > 25 use the normal approximation with continuity correction', () => {
    const tied = [0.05, 0.06, 0.08, 0.03, 0.04, 0.05, 0.06];
    expect(signedRankTest(tied)).toEqual({ pValue: wilcoxonSignedRank(tied).pValue, method: 'normal' });
    expect(signedRankTest([0, ...d10]).method).toBe('normal');
    const d26 = Array.from({ length: 26 }, (_, i) => (i + 1) * (i % 3 ? 1 : -1));
    expect(signedRankTest(d26).method).toBe('normal');
    // Floating-point noise does not hide a tie: 0.91 − 0.85 and 0.94 − 0.88.
    expect(signedRankTest([0.91 - 0.85, 0.94 - 0.88, 0.02, 0.03]).method).toBe('normal');
  });
  it('the pairwise table uses it: an exact pair says so', () => {
    const m = d10.map((v, i) => [1 + v, 1, 0.5 + i / 100]);
    const pw = pairwiseWilcoxonHolm(m, ['a', 'b', 'c']);
    const ab = pw.find((p) => p.a === 'a' && p.b === 'b')!;
    expect(ab.method).toBe('exact');
    expect(ab.pRaw).toBeCloseTo(0.037109375, 12);
  });
  it('Mann-Whitney: exact without ties for n ≤ 25 each = scipy.stats.mannwhitneyu(x, y, method="exact")', () => {
    const r1 = mannWhitneyU([0.9, 0.8, 0.85], [0.7, 0.75]);
    expect(r1).toMatchObject({ method: 'exact', statistic: 6 });
    expect(r1.pValue).toBeCloseTo(0.2, 12);
    const r2 = mannWhitneyU([0.91, 0.88, 0.85, 0.8, 0.87, 0.89, 0.93, 0.86], [0.75, 0.82, 0.7, 0.79, 0.81, 0.68, 0.77]);
    expect(r2.statistic).toBe(54);
    expect(r2.pValue).toBeCloseTo(0.0012432012432012432, 12);
    const r3 = mannWhitneyU([1.1, 2.3, 0.4, 5.6, 3.3, 2.2, 0.9, 4.1, 1.7, 3.9, 2.8, 0.2], [2.5, 6.1, 4.4, 5.2, 3.6, 7.0, 4.9, 1.5, 6.6, 5.8]);
    expect(r3.statistic).toBe(19);
    expect(r3.pValue).toBeCloseTo(0.005644510288473137, 12);
  });
  it('Mann-Whitney: ties keep the normal approximation', () => {
    expect(mannWhitneyU([0.95, 0.91, 0.88, 0.96, 0.9, 0.93, 0.85], [0.8, 0.85, 0.83, 0.9, 0.78, 0.88, 0.84, 0.86]).method).toBe('normal');
  });
});

describe('Iman-Davenport F (Demšar 2006, eq. 3)', () => {
  it('F = (N−1)χ² / (N(k−1) − χ²) with p = scipy.stats.f.sf(F, k−1, (k−1)(N−1))', () => {
    const r = imanDavenport(friedmanTest(M));
    expect(r.statistic).toBeCloseTo(63.00000000000016, 9);
    expect(r.df1).toBe(3);
    expect(r.df2).toBe(18);
    expect(r.pValue / 9.617189067869075e-10).toBeCloseTo(1, 9);
    const ties = [[0, 0, 0, 0.5], [1, 1, 0.9, 1], [0, 0.2, 0.2, 0], [0.8, 0.8, 0.8, 0.8], [0.5, 0.4, 0.5, 0.4], [0, 0, 0.1, 0], [0.9, 0.9, 0.7, 0.9], [0.3, 0.3, 0.3, 0.2]];
    const t = imanDavenport(friedmanTest(ties));
    expect(t.statistic).toBeCloseTo(0.11602209944751082, 10);
    expect(t.pValue).toBeCloseTo(0.9497188297906433, 10);
  });
  it('a perfect ordering (χ² = N(k−1)) gives F = ∞ and no p (the F approximation does not hold there)', () => {
    // Changed in the second review of #196: p = 0 here read as "p < 0.001" and switched Nemenyi on,
    // while the exact permutation p of this matrix is 1/36.
    const r = imanDavenport(friedmanTest([[3, 2, 1], [3, 2, 1], [3, 2, 1]]));
    expect(r.statistic).toBe(Infinity);
    expect(r.pValue).toBeNaN();
  });
});

describe('exact Friedman permutation p (rows permuted independently, (k!)^N configurations)', () => {
  // Reference: brute-force enumeration with itertools.product and scipy.stats.rankdata (scratch py/ref4.py).
  it('k = 3, N = 3, every case ranked the same way: p = 6/216 = 1/36', () => {
    expect(friedmanExactP([[3, 2, 1], [3, 2, 1], [3, 2, 1]])).toBeCloseTo(1 / 36, 14);
  });
  it('k = 2, N = 6, one model better on every case: p = 2/64 = 0.03125, the exact sign test', () => {
    // scipy.stats.binomtest(6, 6).pvalue = 0.03125
    const m = [[0.9, 0.8], [0.85, 0.8], [0.7, 0.6], [0.9, 0.85], [0.8, 0.7], [0.95, 0.9]];
    expect(friedmanExactP(m)).toBe(0.03125);
  });
  it('mixed ranks and ties match the enumeration', () => {
    expect(friedmanExactP([[0.9, 0.8, 0.7], [0.7, 0.9, 0.8], [0.8, 0.7, 0.9], [0.9, 0.8, 0.7]])).toBeCloseTo(1206 / 1296, 14);
    expect(friedmanExactP([[1, 1, 2], [3, 1, 2], [2, 2, 2], [1, 3, 2]])).toBeCloseTo(1152 / 1296, 14);
  });
  it('is null above the enumeration cap (6^8 configurations > 10^6) unless every case ranks the models the same way', () => {
    // Third check of #196: an 8-case matrix with mixed rankings has no exact p; the all-concordant one (formerly
    // the null case here) has the closed form below.
    expect(friedmanExactP([[3, 2, 1], [2, 3, 1], [3, 2, 1], [1, 2, 3], [3, 2, 1], [3, 1, 2], [3, 2, 1], [2, 1, 3]])).toBeNull();
    expect(friedmanExactP(Array.from({ length: 7 }, () => [3, 2, 1]))).toBeCloseTo(6 / 6 ** 7, 14);
  });
  it('perfect concordance has the closed form (k!)^(1−N) at any N (F = ∞)', () => {
    // Only the k! configurations with every row the same strict ranking reach the maximum Σ R², so p = k!·(1/k!)^N.
    const p30 = friedmanExactP(Array.from({ length: 30 }, () => [0.9, 0.8, 0.7]))!;
    expect(p30 / 6 ** -29).toBeCloseTo(1, 12);
    expect(friedmanExactP(Array.from({ length: 8 }, () => [3, 2, 1]))! / 6 ** -7).toBeCloseTo(1, 12);
    // Same as the enumeration where both exist (k = 3, N = 3: 6/216; k = 4, N = 4: 24/24^4).
    expect(friedmanExactP([[3, 2, 1], [3, 2, 1], [3, 2, 1]])).toBeCloseTo(1 / 36, 14);
    expect(friedmanExactP(Array.from({ length: 4 }, () => [4, 3, 2, 1]))! / 24 ** -3).toBeCloseTo(1, 12);
  });
});

describe('the exported tests reject values that are not finite', () => {
  it('signedRankTest and mannWhitneyU throw on NaN rather than rank it', () => {
    expect(() => signedRankTest([0.1, NaN, 0.3])).toThrow(/finite/);
    expect(() => mannWhitneyU([0.1, NaN], [0.2, 0.3])).toThrow(/finite/);
    expect(() => mannWhitneyU([0.1, 0.2], [Infinity, 0.3])).toThrow(/finite/);
  });
});
