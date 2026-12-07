/**
 * Monitoring stat helpers. Reference values computed with SciPy 1.18.1 /
 * statsmodels 0.15.0 (scratch script ref1.py), hardcoded here.
 */
import { describe, expect, it } from 'vitest';
import {
  chi2Sf,
  chiSquareHomogeneity,
  kolmogorovSf,
  ksTwoSample,
  meanCI,
  psi,
  tQuantile975,
  twoProportionZ,
} from '../src/lib/monitor/stats';
import { wilsonInterval } from '../src/lib/benchmark/concordance';

describe('chi-square', () => {
  it('survival function matches scipy.stats.chi2.sf', () => {
    expect(chi2Sf(3.84, 1)).toBeCloseTo(0.05004352124870519, 9);
    expect(chi2Sf(10.5, 4)).toBeCloseTo(0.03279698999488366, 9);
    expect(chi2Sf(0.3, 2)).toBeCloseTo(0.8607079764250578, 9);
    expect(chi2Sf(25, 7)).toBeCloseTo(0.0007588002556582502, 10);
    expect(chi2Sf(150, 3) / 2.6349139284880416e-32).toBeCloseTo(1, 6);
  });

  it('2xk homogeneity matches scipy chi2_contingency(correction=False)', () => {
    const r = chiSquareHomogeneity([30, 20, 10], [20, 20, 25]);
    expect(r.chi2).toBeCloseTo(8.241758241758244, 9);
    expect(r.df).toBe(2);
    expect(r.p).toBeCloseTo(0.01623023982560873, 9);
  });

  it('drops categories empty in both windows', () => {
    const r = chiSquareHomogeneity([30, 0, 20, 10], [20, 0, 20, 25]);
    expect(r.df).toBe(2);
  });
});

describe('two-sample Kolmogorov-Smirnov', () => {
  it('exact p for small samples matches scipy ks_2samp(method="exact")', () => {
    const r = ksTwoSample(
      [0.1, 0.4, -0.3, 0.8, 0.0, -0.5, 0.2, 0.6],
      [0.9, 1.2, 0.5, 1.4, 0.7, 1.1, 0.3, 1.6]
    );
    expect(r.d).toBeCloseTo(0.625, 12);
    expect(r.p).toBeCloseTo(0.08702408702408701, 10);
    expect(r.method).toBe('exact');
  });

  it('handles ties and unequal sizes', () => {
    const r = ksTwoSample([1, 1, 2, 2, 3, 3, 3, 4, 5, 5], [2, 3, 3, 4, 4, 5, 5, 5, 6, 6, 6]);
    expect(r.d).toBeCloseTo(0.42727272727272736, 12);
    expect(r.p).toBeCloseTo(0.22742376302747822, 9);
  });

  it('exact p for 60 vs 45 samples', () => {
    // numpy default_rng(7): x ~ N(0,1) n=60, y ~ N(0.5,1) n=45, rounded to 3 dp.
    const r = ksTwoSample(KS_X, KS_Y);
    expect(r.d).toBeCloseTo(0.3833333333333333, 12);
    expect(r.p).toBeCloseTo(0.0007346734702979037, 10);
  });

  it('asymptotic Kolmogorov survival matches scipy kstwobign.sf', () => {
    expect(kolmogorovSf(0.5)).toBeCloseTo(0.9639452436648751, 9);
    expect(kolmogorovSf(1.0)).toBeCloseTo(0.26999967167735456, 9);
    expect(kolmogorovSf(1.36)).toBeCloseTo(0.049485876755377876, 9);
    expect(kolmogorovSf(2.0)).toBeCloseTo(0.0006709252557796953, 10);
  });
});

describe('other helpers', () => {
  it('PSI matches the report test vector', () => {
    expect(psi([0.2, 0.3, 0.3, 0.2], [0.1, 0.25, 0.35, 0.3])).toBeCloseTo(0.1266848406978716, 12);
  });

  it('pooled two-proportion z matches statsmodels proportions_ztest', () => {
    const r = twoProportionZ(80, 100, 60, 100);
    expect(r.z).toBeCloseTo(3.086066999241839, 9);
    expect(r.p).toBeCloseTo(0.0020282311484520745, 6);
  });

  it('t quantile matches scipy t.ppf(0.975, df)', () => {
    const want = [
      12.706204736174694, 4.302652729749462, 2.5705818356363146, 2.228138851986274,
      2.0422724563012378, 1.9839715185235518,
    ];
    [1, 2, 5, 10, 30, 100].forEach((df, i) => expect(tQuantile975(df)).toBeCloseTo(want[i]!, 6));
  });

  it('mean with t-based 95% CI', () => {
    const r = meanCI([0.81, 0.77, 0.9, 0.85, 0.62, 0.95, 0.88, 0.7]);
    expect(r.estimate).toBeCloseTo(0.81, 12);
    expect(r.low).toBeCloseTo(0.7184184965354298, 6);
    expect(r.high).toBeCloseTo(0.9015815034645703, 6);
  });

  it('Wilson interval is exported from the benchmark concordance module', () => {
    const r = wilsonInterval(16, 20);
    expect(r.low).toBeCloseTo(0.5839825677481064, 6);
    expect(r.high).toBeCloseTo(0.919342337420202, 6);
  });
});

const KS_X = [
  0.001, 0.299, -0.274, -0.891, -0.455, -0.992, 0.06, 1.34, -0.492, -0.62, 0.49, 0.357, 0.105,
  -0.93, -0.029, 0.695, -1.344, -0.458, -1.901, -1.29, -1.842, -0.235, -1.267, 0.271, 0.157, -0.187,
  -2.517, -0.539, -0.049, 0.113, -1.53, -0.478, -0.979, -0.809, 1.061, -0.808, -0.033, 0.884,
  -0.584, -0.112, 0.11, 0.064, -1.225, 0.076, 1.359, -1.547, 0.859, 0.119, -0.641, 2.0, 0.762,
  -1.199, 0.075, 0.577, -0.189, 0.683, -0.067, 0.667, 1.439, -0.676,
];
const KS_Y = [
  0.703, 0.037, 0.627, -0.687, -0.079, 0.304, 1.399, 1.645, -0.824, -0.295, 1.147, -1.492, 0.037,
  0.403, 1.757, 1.189, 0.173, 0.131, 0.25, 2.024, 0.072, 0.196, 0.853, 0.379, 0.303, -0.614, 0.488,
  0.056, 1.666, 1.153, 0.476, 1.168, 0.16, 1.552, 0.495, 1.083, -0.791, 0.847, -1.188, -1.535,
  0.196, -0.4, 0.664, 2.745, -0.332,
];
