/**
 * Direct standardisation and the Mantel-Haenszel / Sato cross-check
 * (src/lib/stats/standardise.ts; #258 slice S5; evaluation review §2.4,
 * strict review T10).
 *
 * The Simpson's-paradox fixture of the evaluation review §2.4 (hand-computed
 * there): reference-positive exams found by the product,
 *   site A: small 20/40, large 45/50 (crude 0.722222)
 *   site B: small  9/20, large 72/80 (crude 0.810000, B looks better)
 * standardised to the pooled mix (small 60, large 130):
 *   A = 0.773684 (SE 0.038287, Wald 0.698642 to 0.848726)
 *   B = 0.757895 (SE 0.041961, Wald 0.675652 to 0.840137) (A is slightly better)
 *   A − B = 0.015789, SE 0.056804, Wald −0.095544 to 0.127123
 *   MH RD A − B = 0.015116, Sato variance 0.0031120, CI −0.094221 to 0.124453.
 *
 * The MH/Sato numbers are pinned to R 4.3.3 (scripts/stats_refs_s5.R): epiR
 * 3.0.3's own `zMHRD.Sato` (the function behind
 * `epi.2by2(method = "cohort.count")$massoc.detail$ARisk.mh.sato`, sourced
 * from the CRAN source package) and the same formula written out in base R,
 * which agree to 1e-14; the full-precision values below are what that script
 * prints. epiR gives the estimate and limits; the variance is from the base-R
 * version.
 */
import { describe, expect, it } from 'vitest';
import { mhRiskDifference, standardisedDifference, standardisedProportion, standardWeights } from '../src/lib/stats/standardise';

const A = [
  { x: 20, n: 40 },
  { x: 45, n: 50 },
];
const B = [
  { x: 9, n: 20 },
  { x: 72, n: 80 },
];
const W = standardWeights([60, 130]);

const close = (a: number, b: number, tol: number) => expect(Math.abs(a - b), `${a} vs ${b}`).toBeLessThanOrEqual(tol);

describe('direct standardisation, the evaluation review §2.4 fixture (Simpson’s paradox)', () => {
  it('crude says B is better; standardised to the pooled mix, A is slightly better', () => {
    expect(65 / 90).toBeLessThan(81 / 100);
    const a = standardisedProportion(A, W, 0.05);
    const b = standardisedProportion(B, W, 0.05);
    expect(a.estimate).toBeGreaterThan(b.estimate);
    close(a.estimate, 0.773684, 5e-7);
    close(a.se, 0.038287, 5e-7);
    close(a.low, 0.698642, 5e-7);
    close(a.high, 0.848726, 5e-7);
    close(b.estimate, 0.757895, 5e-7);
    close(b.se, 0.041961, 5e-7);
    close(b.low, 0.675652, 5e-7);
    close(b.high, 0.840137, 5e-7);
    // Exact fractions: 0.315789… × 0.5 + 0.684210… × 0.9 = 147/190 and 144/190.
    close(a.estimate, 147 / 190, 1e-15);
    close(b.estimate, 144 / 190, 1e-15);
  });

  it('the difference of the standardised values, with the Wald interval', () => {
    const d = standardisedDifference(A, B, W, 0.05);
    close(d.estimate, 0.015789, 5e-7);
    close(d.se, 0.056804, 5e-7);
    close(d.low, -0.095544, 5e-7);
    close(d.high, 0.127123, 5e-7);
  });

  it('weights are the standard’s counts over their total; a zero total or a negative count is refused', () => {
    expect(W).toEqual([60 / 190, 130 / 190]);
    expect(() => standardWeights([0, 0])).toThrow(/no units/);
    expect(() => standardWeights([1, -1])).toThrow(RangeError);
    expect(() => standardisedProportion(A, [0.5, 0.6], 0.05)).toThrow(/sum to 1/);
    expect(() => standardisedProportion(A, [1], 0.05)).toThrow(/one weight per stratum/);
  });

  it('one stratum only: the standardised value equals the crude one (strict review T10)', () => {
    const s = standardisedProportion([{ x: 65, n: 90 }], [1], 0.05);
    expect(s.estimate).toBe(65 / 90);
  });

  it('an empty stratum with weight above 0 is not estimable and is named, never dropped (§2.4 edge cases)', () => {
    const s = standardisedProportion([{ x: 0, n: 0 }, { x: 45, n: 50 }], W, 0.05);
    expect(s.estimate).toBeNaN();
    expect(s.low).toBeNaN();
    expect(s.emptyStrata).toEqual([0]);
    // A stratum with weight 0 adds nothing, so its being empty does not matter.
    const t = standardisedProportion([{ x: 0, n: 0 }, { x: 45, n: 50 }], [0, 1], 0.05);
    expect(t.estimate).toBe(0.9);
    expect(t.emptyStrata).toEqual([]);
    const d = standardisedDifference([{ x: 0, n: 0 }, { x: 45, n: 50 }], B, W, 0.05);
    expect(d.estimate).toBeNaN();
  });

  it('p̂ = 0 or 1 in a stratum adds no Wald variance (one more reason the bootstrap is primary)', () => {
    const s = standardisedProportion([{ x: 10, n: 10 }, { x: 0, n: 5 }], [0.5, 0.5], 0.05);
    expect(s.se).toBe(0);
    expect(s.low).toBe(0.5);
  });
});

describe('Mantel-Haenszel risk difference with the Sato variance (cross-check)', () => {
  const strata = A.map((a, i) => ({ a: a.x, n1: a.n, c: B[i]!.x, n0: B[i]!.n }));

  it('the evaluation review’s values', () => {
    const m = mhRiskDifference(strata, 0.05);
    close(m.estimate, 0.015116, 5e-7);
    close(m.variance, 0.003112, 5e-7);
    close(m.low, -0.094221, 5e-7);
    close(m.high, 0.124453, 5e-7);
    expect(m.used).toEqual([0, 1]);
    expect(m.oneSided).toEqual([]);
  });

  it('pinned to R 4.3.3 (scripts/stats_refs_s5.R), to 1e-12', () => {
    const m = mhRiskDifference(strata, 0.05);
    close(m.estimate, R.estimate, 1e-12);
    close(m.variance, R.variance, 1e-12);
    close(m.low, R.low, 1e-9);
    close(m.high, R.high, 1e-9);
    const t = mhRiskDifference(R_SECOND.strata, 0.1);
    close(t.estimate, R_SECOND.estimate, 1e-12);
    close(t.variance, R_SECOND.variance, 1e-12);
    close(t.low, R_SECOND.low, 1e-9);
    close(t.high, R_SECOND.high, 1e-9);
  });

  it('a stratum one site has no units in adds nothing and is named; none in common is not estimable', () => {
    const m = mhRiskDifference([...strata, { a: 3, n1: 4, c: 0, n0: 0 }], 0.05);
    close(m.estimate, 0.015116279069767442, 1e-15);
    expect(m.oneSided).toEqual([2]);
    expect(m.used).toEqual([0, 1]);
    const none = mhRiskDifference([{ a: 3, n1: 4, c: 0, n0: 0 }], 0.05);
    expect(none.estimate).toBeNaN();
    expect(none.oneSided).toEqual([0]);
  });

  it('one stratum: the MH difference is the crude difference', () => {
    const m = mhRiskDifference([{ a: 65, n1: 90, c: 81, n0: 100 }], 0.05);
    close(m.estimate, 65 / 90 - 81 / 100, 1e-15);
  });
});

/** Printed by `Rscript scripts/stats_refs_s5.R` (R 4.3.3, epiR); see the header. */
const R = { estimate: 0.015116279069767442, variance: 0.0031119791339127372, low: -0.094220538580030391, high: 0.12445309671956527 };
const R_SECOND = {
  strata: [
    { a: 12, n1: 15, c: 30, n0: 41 },
    { a: 7, n1: 20, c: 3, n0: 9 },
    { a: 40, n1: 44, c: 18, n0: 25 },
  ],
  estimate: 0.11674664346598754,
  variance: 0.0051591782187510333,
  low: -0.0013989483191208796,
  high: 0.23489223525109595,
};
