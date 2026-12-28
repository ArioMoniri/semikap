/**
 * Proportion and rate intervals (#258 slice S1).
 *
 * Reference values and their sources:
 * - Wilson: statsmodels 0.15.0 `proportion_confint(x, n, alpha, method='wilson')`.
 *   81/263 and 15/148 are the worked examples of Newcombe 1998a (Stat Med 17:857).
 * - Newcombe independent difference, method 10: the eight examples of Newcombe 1998a
 *   (Stat Med 17:873) Table II, at 4 decimals as printed there, and to 1e-9 against
 *   statsmodels 0.15.0 `confint_proportions_2indep(..., method='newcomb', compare='diff')`.
 * - Newcombe paired difference, method 10: every method-10 row of Newcombe 1998b
 *   (Stat Med 17:2635-2650) Table III, at the 4 decimals printed there. The paper's
 *   cells (e, f, g, h) are our (a, b, c, d), and θ = (f − g)/n.
 * - Every value here is printed by scripts/stats_refs_s1.py.
 * - Garwood exact Poisson: scipy 1.18.1 `chi2.ppf(alpha/2, 2k)/2`, `chi2.ppf(1 - alpha/2, 2k + 2)/2`.
 */

import { describe, expect, it } from 'vitest';
import {
  newcombeDiff,
  newcombePairedDiff,
  poissonExact,
  poissonRate,
  wilson,
  wilsonInterval,
  zForAlpha,
} from '../src/lib/stats/proportions';
import { wilsonInterval as wilsonFromBenchmark } from '../src/lib/benchmark/concordance';

const close = (got: number, want: number, tol: number) =>
  expect(Math.abs(got - want)).toBeLessThanOrEqual(tol);

describe('wilson', () => {
  // [x, n, 95% low, high, 90% low, high, 99% low, high]
  const rows: [number, number, number, number, number, number, number, number][] = [
    [81, 263, 0.2552885199, 0.366209577, 0.2633136172, 0.3565663496, 0.2401369027, 0.3852825023],
    [15, 148, 0.0623863995, 0.1604872417, 0.0674432622, 0.1495729317, 0.0536448696, 0.1832673501],
    [0, 20, 0, 0.1611251581, 0, 0.1191578374, 0, 0.2491054011],
    [1, 29, 0.0061132143, 0.1717552188, 0.007730808, 0.1406830951, 0.0040614942, 0.2382542531],
    [20, 20, 0.8388748419, 1, 0.8808421626, 1, 0.7508945989, 1],
    [8, 10, 0.4901624715, 0.9433178485, 0.5407928057, 0.9314420123, 0.4008186965, 0.9598688475],
    [0, 1, 0, 0.7934506856, 0, 0.7301340512, 0, 0.8690224567],
  ];
  it.each(rows)(
    '%i/%i matches statsmodels at 95%, 90% and 99%',
    (x, n, l95, h95, l90, h90, l99, h99) => {
      for (const [alpha, lo, hi] of [
        [0.05, l95, h95],
        [0.1, l90, h90],
        [0.01, l99, h99],
      ] as const) {
        const r = wilson(x, n, alpha);
        expect(r.estimate).toBe(x / n);
        close(r.low, lo, 1e-9);
        close(r.high, hi, 1e-9);
      }
    }
  );
  it('gives exact 0 and 1 at the ends', () => {
    expect(wilson(0, 20).low).toBe(0);
    expect(wilson(20, 20).high).toBe(1);
  });
  it('0/0 is not estimable, never 0', () => {
    const r = wilson(0, 0);
    expect(Number.isNaN(r.estimate) && Number.isNaN(r.low) && Number.isNaN(r.high)).toBe(true);
  });
  it('refuses impossible counts', () => {
    expect(() => wilson(5, 4)).toThrow();
    expect(() => wilson(-1, 4)).toThrow();
    expect(() => wilson(1.5, 4)).toThrow();
    expect(() => wilson(1, 4, 0)).toThrow();
  });
  it('z for α = 0.05 is 1.959963985 (scipy norm.ppf(0.975))', () => {
    close(zForAlpha(0.05), 1.959963984540054, 1e-8);
  });
});

describe('wilsonInterval (moved, numbers unchanged)', () => {
  it('benchmark/concordance re-exports the same function', () => {
    expect(wilsonFromBenchmark).toBe(wilsonInterval);
  });
  it('keeps the app’s z = 1.959964 default and accepts non-whole counts as before', () => {
    // Values from the formula with z = 1.959964 (the constant callers have always used).
    const z = 1.959964;
    const p = 81 / 263;
    const d = 1 + (z * z) / 263;
    const c = (p + (z * z) / (2 * 263)) / d;
    const m = (z / d) * Math.sqrt((p * (1 - p)) / 263 + (z * z) / (4 * 263 * 263));
    expect(wilsonInterval(81, 263)).toEqual({ low: c - m, high: c + m });
    expect(Number.isNaN(wilsonInterval(0, 0).low)).toBe(true);
    expect(wilsonInterval(2.5, 10).low).toBeGreaterThan(0);
  });
});

describe('newcombeDiff (independent, method 10)', () => {
  // [x1, n1, x2, n2, D, L, U (statsmodels), L, U (Table II, 4 dp)]
  const rows: [number, number, number, number, number, number, number, number, number][] = [
    [56, 70, 48, 80, 0.2, 0.0524314724, 0.333872654, 0.0524, 0.3339],
    [9, 10, 3, 10, 0.6, 0.1705227239, 0.8090179735, 0.1705, 0.809],
    [6, 7, 2, 7, 4 / 7, 0.0582279275, 0.8062496375, 0.0582, 0.8062],
    [5, 56, 0, 29, 5 / 56, -0.0381371479, 0.1925600139, -0.0381, 0.1926],
    [0, 10, 0, 20, 0, -0.1611251581, 0.2775327999, -0.1611, 0.2775],
    [0, 10, 0, 10, 0, -0.2775327999, 0.2775327999, -0.2775, 0.2775],
    [10, 10, 0, 20, 1, 0.6790860371, 1, 0.6791, 1],
    [10, 10, 0, 10, 1, 0.6075093504, 1, 0.6075, 1],
  ];
  it.each(rows)('%i/%i − %i/%i', (x1, n1, x2, n2, D, L, U, L4, U4) => {
    const r = newcombeDiff(x1, n1, x2, n2);
    close(r.estimate, D, 1e-12);
    close(r.low, L, 1e-9);
    close(r.high, U, 1e-9);
    close(r.low, L4, 5e-5);
    close(r.high, U4, 5e-5);
  });
  it('honours alpha (statsmodels, α = 0.10)', () => {
    const r = newcombeDiff(56, 70, 48, 80, 0.1);
    close(r.low, 0.0765641915, 1e-9);
    close(r.high, 0.3136445836, 1e-9);
  });
  // A second, independent reference (#258 S4): R 4.3.3, written by `Rscript scripts/stats_refs_s4.R`.
  // Each group's Wilson limits come from base R `prop.test(x, n, correct = FALSE)$conf.int`, checked there
  // against CRAN PropCIs::scoreci (4 decimals), and are combined by method 10 in R. PropCIs::diffscoreci
  // is the Mee / Miettinen-Nurminen interval, not this one. [x1, n1, x2, n2, α, D, L, U]
  const R: [number, number, number, number, number, number, number, number][] = [
    [56, 70, 48, 80, 0.05, 0.2, 0.052431472402, 0.333872654037],
    [9, 10, 3, 10, 0.05, 0.6, 0.170522723935, 0.809017973535],
    [6, 7, 2, 7, 0.05, 0.571428571429, 0.058227927482, 0.806249637524],
    [5, 56, 0, 29, 0.05, 0.089285714286, -0.038137147904, 0.192560013855],
    [0, 10, 0, 20, 0.05, 0, -0.161125158053, 0.277532799863],
    [0, 10, 0, 10, 0.05, 0, -0.277532799863, 0.277532799863],
    [10, 10, 0, 20, 0.05, 1, 0.679086037142, 1],
    [10, 10, 0, 10, 0.05, 1, 0.607509350431, 1],
    [48, 80, 56, 70, 0.05, -0.2, -0.333872654037, -0.052431472402],
    [3, 10, 9, 10, 0.05, -0.6, -0.809017973535, -0.170522723935],
    [56, 70, 48, 80, 0.1, 0.2, 0.076564191544, 0.313644583583],
    [0, 10, 0, 10, 0.1, 0, -0.212941970083, 0.212941970083],
    [41, 50, 45, 50, 0.05, -0.08, -0.219888841991, 0.060279929783],
    [27, 30, 28, 30, 0.05, -0.033333333333, -0.196808297089, 0.127163796964],
    [120, 150, 131, 150, 0.05, -0.073333333333, -0.157011076677, 0.010839830503],
  ];
  it.each(R)('R: %i/%i − %i/%i at α = %s', (x1, n1, x2, n2, alpha, D, L, U) => {
    const r = newcombeDiff(x1, n1, x2, n2, alpha);
    close(r.estimate, D, 1e-11);
    close(r.low, L, 1e-9);
    close(r.high, U, 1e-9);
  });
  it('9/10 − 3/10 by hand (z = 1.959963985, Wilson 0.5958500 to 0.9821238 and 0.1077913 to 0.6032219)', () => {
    // L = 0.6 − √((0.9 − 0.5958500)² + (0.6032219 − 0.3)²) = 0.1705227,
    // U = 0.6 + √((0.9821238 − 0.9)² + (0.3 − 0.1077913)²) = 0.8090180.
    const r = newcombeDiff(9, 10, 3, 10);
    close(r.low, 0.1705227, 1e-7);
    close(r.high, 0.809018, 1e-6);
  });
  it('an empty group is not estimable', () => {
    expect(Number.isNaN(newcombeDiff(0, 0, 3, 10).low)).toBe(true);
    expect(Number.isNaN(newcombeDiff(3, 10, 0, 0).estimate)).toBe(true);
  });
});

describe('newcombePairedDiff (paired, method 10)', () => {
  // Newcombe 1998b Table III, method 10: [e, f, g, h, L, U].
  const table3: [number, number, number, number, number, number][] = [
    [36, 12, 2, 0, 0.0569, 0.3404],
    [20, 12, 2, 16, 0.0562, 0.3292],
    [18, 12, 2, 18, 0.0562, 0.329],
    [36, 14, 0, 0, 0.1528, 0.4167],
    [35, 14, 0, 1, 0.1461, 0.4175],
    [18, 14, 0, 18, 0.1441, 0.3963],
    [2, 97, 1, 0, 0.8721, 0.9854],
    [1, 97, 1, 1, 0.8736, 0.985],
    [0, 29, 1, 0, 0.6666, 0.9882],
    [2, 98, 0, 0, 0.9178, 0.9945],
    [1, 98, 0, 1, 0.9171, 0.9916],
    [0, 30, 0, 0, 0.8395, 1],
    [54, 0, 0, 0, -0.0664, 0.0664],
    [53, 0, 0, 1, -0.0729, 0.0729],
    [30, 0, 0, 24, -0.0358, 0.0358],
    [29, 0, 0, 25, -0.0354, 0.0354],
    [28, 0, 0, 26, -0.0352, 0.0352],
    [27, 0, 0, 27, -0.0351, 0.0351],
  ];
  it.each(table3)('(%i, %i, %i, %i) matches the published method-10 limits', (a, b, c, d, L, U) => {
    const r = newcombePairedDiff(a, b, c, d);
    close(r.estimate, (b - c) / (a + b + c + d), 1e-12);
    // Half a unit in the 4th decimal. One row, (1, 97, 1, 1), needs a full unit: there
    // ad − bc < 0, so method 10 equals method 8, and the paper prints 0.8737 for method 8
    // and 0.8736 for method 10. We get 0.873672, i.e. the method-8 rounding.
    const tol = a === 1 && b === 97 ? 1e-4 : 5e-5;
    close(r.low, L, tol);
    close(r.high, U, tol);
  });
  it('the first Table III row to 7 decimals (SciPy, scripts/stats_refs_s1.py)', () => {
    const r = newcombePairedDiff(36, 12, 2, 0);
    close(r.low, 0.0569296, 1e-7);
    close(r.high, 0.3404276, 1e-7);
  });
  it('n = 0 is not estimable', () => {
    expect(Number.isNaN(newcombePairedDiff(0, 0, 0, 0).low)).toBe(true);
  });
  it('is narrower than the unpaired interval when pairs agree', () => {
    const paired = newcombePairedDiff(30, 0, 0, 24);
    const unpaired = newcombeDiff(30, 54, 30, 54);
    expect(paired.high - paired.low).toBeLessThan(unpaired.high - unpaired.low);
  });
});

describe('poissonExact and poissonRate (Garwood)', () => {
  // [k, 95% low, high, 90% low, high]
  const rows: [number, number, number, number, number][] = [
    [0, 0, 3.6888794541, 0, 2.9957322736],
    [1, 0.025317808, 5.5716433909, 0.0512932944, 4.7438645184],
    [10, 4.7953886961, 18.390356042, 5.4254056971, 16.9622192357],
    [37, 26.0514145671, 50.9996261419, 27.594615541, 48.6754851895],
  ];
  it.each(rows)('k = %i matches scipy chi2.ppf', (k, l95, h95, l90, h90) => {
    const a = poissonExact(k);
    close(a.low, l95, 1e-8);
    close(a.high, h95, 1e-8);
    const b = poissonExact(k, 0.1);
    close(b.low, l90, 1e-8);
    close(b.high, h90, 1e-8);
  });
  it('divides by the exposure: 10 false alarms in 2.5 mm² is 4.0 per mm² (1.918–7.356)', () => {
    const r = poissonRate(10, 2.5);
    expect(r.estimate).toBe(4);
    close(r.low, 4.7953886961 / 2.5, 1e-8);
    close(r.high, 18.390356042 / 2.5, 1e-8);
    expect(r.count).toBe(10);
    expect(r.exposure).toBe(2.5);
  });
  it('per exam: 0 false alarms in 50 exams', () => {
    const r = poissonRate(0, 50);
    expect(r.estimate).toBe(0);
    expect(r.low).toBe(0);
    close(r.high, 3.6888794541 / 50, 1e-9);
  });
  it('no exposure is not estimable; bad input is refused', () => {
    expect(Number.isNaN(poissonRate(0, 0).estimate)).toBe(true);
    expect(() => poissonRate(-1, 5)).toThrow();
    expect(() => poissonRate(1, -5)).toThrow();
    expect(() => poissonRate(1, Number.NaN)).toThrow();
  });
});
