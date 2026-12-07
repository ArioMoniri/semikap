import { describe, expect, it } from 'vitest';
import { deLongTest } from '../src/lib/stats/roc-compare';

/*
 * Reference values: an independent NumPy implementation of DeLong, DeLong &
 * Clarke-Pearson (1988) that builds the structural components from the full
 * m × n Heaviside kernel (not the midrank shortcut used in the code), with
 * scipy.stats.norm.ppf / norm.sf (SciPy 1.18.1, NumPy 2.5.3). AUC also checked
 * against scipy.stats.mannwhitneyu U / (m·n). The CI conventions match pROC:
 * ΔAUC ± z_{1−α/2}·SE(ΔAUC) (roc.test, paired DeLong), and a per-model
 * AUC ± z·SE(AUC) clipped to [0, 1] (ci.auc, method "delong").
 */
const y = [0, 0, 1, 1, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1, 1, 1, 1, 0, 1, 1, 1, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1, 0, 0, 1, 1, 0];
const a = [0.54, 0.28, 0.38, 0.69, 0.1, 0.76, 0.1, 0.28, 0.21, 0.72, 0.01, 0.84, 0.45, 0.19, 0.39, 0.26, 0.99, 0.72, 0.69, 0.8, 0.71, 0.2, 0.88, 0.86, 0.57, 0.21, 0.12, 0.32, 0.45, 0.99, 0.82, 0.64, 0.01, 0.16, 0.44, 0.32, 0.2, 0.2, 0.45, 0.2, 0.41, 0.23, 0.28, 0.99, 0.6, 0.18, 0.8, 0.01, 0.61, 0.36, 0.62, 0.82, 0.21, 0.29, 0.81, 0.3, 0.14, 0.64, 0.88, 0.56];
const b = [0.56, 0.16, 0.5, 0.82, 0.3, 0.44, 0.01, 0.24, 0.23, 0.79, 0.25, 0.94, 0.44, 0.11, 0.46, 0.35, 0.5, 0.8, 0.72, 0.95, 0.62, 0.63, 0.89, 0.65, 0.39, 0.21, 0.42, 0.73, 0.39, 0.33, 0.55, 0.73, 0.36, 0.06, 0.39, 0.19, 0.71, 0.36, 0.76, 0.4, 0.32, 0.44, 0.29, 0.79, 0.29, 0.49, 0.7, 0.24, 0.93, 0.6, 0.63, 0.99, 0.01, 0.01, 0.63, 0.46, 0.37, 0.53, 0.69, 0.36];

describe('DeLong confidence intervals', () => {
  it('returns the ΔAUC CI, SE and per-model AUC CIs (NumPy/SciPy reference, 60 cases with ties)', () => {
    const r = deLongTest(y, a, b);
    expect(r.auc1).toBeCloseTo(0.9502262443438914, 12);
    expect(r.auc2).toBeCloseTo(0.8800904977375565, 12);
    expect(r.variance).toBeCloseTo(0.0023586709626102773, 14);
    expect(r.se).toBeCloseTo(0.04856615037873887, 12);
    expect(r.z).toBeCloseTo(1.4441281851533905, 9);
    expect(r.pValue).toBeCloseTo(0.1487029211237824, 6);
    expect(r.ciLow).toBeCloseTo(-0.02505215900374967, 7);
    expect(r.ciHigh).toBeCloseTo(0.16532365221641931, 7);
    expect(r.confLevel).toBe(0.95);
    expect(r.auc1Se).toBeCloseTo(0.030688113447152398, 12);
    expect(r.auc2Se).toBeCloseTo(0.04323915186310185, 12);
    expect(r.auc1Ci[0]).toBeCloseTo(0.8900786472339933, 7);
    expect(r.auc1Ci[1]).toBe(1); // clipped like pROC
    expect(r.auc2Ci[0]).toBeCloseTo(0.7953433173638189, 7);
    expect(r.auc2Ci[1]).toBeCloseTo(0.9648376781112942, 7);
    expect(r.test).toMatch(/DeLong/);
  });

  it('uses the requested α for the interval (90%)', () => {
    const r = deLongTest(y, a, b, 0.1);
    expect(r.confLevel).toBeCloseTo(0.9, 12);
    expect(r.ciLow).toBeCloseTo(-0.009748461991204424, 7);
    expect(r.ciHigh).toBeCloseTo(0.15001995520387407, 7);
    expect(r.auc1Ci[0]).toBeCloseTo(0.8997487896360445, 7);
  });

  it('the 10-case fixture: CI −0.10267 to 0.46267, AUC_A CI degenerate at 1', () => {
    const r = deLongTest(
      [1, 1, 1, 1, 0, 0, 0, 0, 1, 0],
      [0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.35, 0.2, 0.85, 0.3],
      [0.6, 0.55, 0.8, 0.4, 0.5, 0.45, 0.3, 0.35, 0.7, 0.6],
    );
    expect(r.ciLow).toBeCloseTo(-0.10267002577287493, 7);
    expect(r.ciHigh).toBeCloseTo(0.462670025772875, 7);
    expect(r.auc1Ci).toEqual([1, 1]);
    expect(r.auc2Ci[0]).toBeCloseTo(0.5373299742271249, 7);
    expect(r.auc2Ci[1]).toBe(1);
  });

  it('a CI that excludes 0 agrees with p < α', () => {
    const r = deLongTest(y, a, b.map((v, i) => (i % 3 === 0 ? 0.5 : v)));
    expect(r.ciLow > 0 || r.ciHigh < 0).toBe(r.pValue < 0.05);
  });

  it('identical models: CI collapses to [0, 0]', () => {
    const r = deLongTest(y, a, a);
    expect(r.ciLow).toBe(0);
    expect(r.ciHigh).toBe(0);
  });
});
