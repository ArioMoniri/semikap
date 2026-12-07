/**
 * Decision-aware scoring: elementary threshold loss, threshold-weighted proper
 * score S_ν, decision curves, and the paired S_ν comparison.
 *
 * Reference values: scipy.integrate.quad (SciPy 1.18.1, epsabs 1e-14) of
 * ∫ ℓ_t(c, y) w(t) dt with w = Beta(2,5) pdf and w = 0.7·TN(0.1, 0.03) + 0.3·TN(0.4, 0.05)
 * (normal kernels truncated to [0,1] and renormalised). Decision-curve values are the
 * Vickers & Elkin (2006) formulas evaluated in NumPy.
 */

import { describe, expect, it } from 'vitest';
import {
  compareThresholdWeightedScores,
  decisionCurve,
  elementaryLoss,
  meanThresholdWeightedScore,
  thresholdGrid,
  thresholdWeightedScore,
  weightDensity,
} from '../src/lib/eval/decision';
import { brierScore } from '../src/lib/metrics/classification';

const CS = [0.1, 0.35, 0.8, 0.62, 0.05, 0.97];
const YS = [0, 1, 1, 0, 0, 1];

describe('elementaryLoss', () => {
  it('charges (1 − t) for a missed positive and t for a false alarm', () => {
    expect(elementaryLoss(0.3, 0.2, 1)).toBeCloseTo(0.7, 15);
    expect(elementaryLoss(0.3, 0.4, 1)).toBe(0);
    expect(elementaryLoss(0.3, 0.4, 0)).toBeCloseTo(0.3, 15);
    expect(elementaryLoss(0.3, 0.2, 0)).toBe(0);
    // c = t counts as "treat" (positive call).
    expect(elementaryLoss(0.3, 0.3, 0)).toBeCloseTo(0.3, 15);
  });
});

describe('thresholdWeightedScore', () => {
  it('uniform ν equals one half of the squared error (Brier / 2), per case and on average', () => {
    CS.forEach((c, i) => {
      expect(thresholdWeightedScore(c, YS[i]!, { kind: 'uniform' })).toBeCloseTo((c - YS[i]!) ** 2 / 2, 14);
      expect(thresholdWeightedScore(c, YS[i]!, { kind: 'uniform' }, { method: 'numeric' })).toBeCloseTo(
        (c - YS[i]!) ** 2 / 2,
        13,
      );
    });
    expect(meanThresholdWeightedScore(CS, YS, { kind: 'uniform' })).toBeCloseTo(brierScore(YS, CS) / 2, 14);
  });

  const beta = [
    0.007340428571428573, 0.16699897209821424, 0.0002651428571428568, 0.2633790237860571, 0.001073440848214286,
    3.551271428571441e-9,
  ];
  it('Beta(2,5) ν matches scipy quad (closed form and numeric)', () => {
    CS.forEach((c, i) => {
      expect(thresholdWeightedScore(c, YS[i]!, { kind: 'beta', a: 2, b: 5 })).toBeCloseTo(beta[i]!, 12);
      expect(thresholdWeightedScore(c, YS[i]!, { kind: 'beta', a: 2, b: 5 }, { method: 'numeric' })).toBeCloseTo(
        beta[i]!,
        11,
      );
    });
  });

  const mix = [
    0.026635994222965167, 0.14781249342455074, 3.619322408383863e-17, 0.19003137811889437, 0.001259198652257491,
    1.6107556691834385e-32,
  ];
  it('kernel mixture around clinical thresholds matches scipy quad', () => {
    const nu = { kind: 'kernels' as const, centers: [0.1, 0.4], width: 0.03, widths: [0.03, 0.05], weights: [0.7, 0.3] };
    CS.forEach((c, i) => {
      expect(thresholdWeightedScore(c, YS[i]!, nu)).toBeCloseTo(mix[i]!, 11);
    });
  });

  it('weight densities integrate to 1', () => {
    for (const nu of [
      { kind: 'uniform' as const },
      { kind: 'beta' as const, a: 2, b: 5 },
      { kind: 'kernels' as const, centers: [0.05, 0.5], width: 0.04 },
    ]) {
      const w = weightDensity(nu);
      let s = 0;
      const N = 20000;
      for (let k = 0; k < N; k++) s += w((k + 0.5) / N) / N;
      expect(s).toBeCloseTo(1, 4);
    }
  });

  it('rejects invalid inputs with precise messages', () => {
    expect(() => thresholdWeightedScore(1.2, 1, { kind: 'uniform' })).toThrow(/probability/);
    expect(() => thresholdWeightedScore(0.5, 2, { kind: 'uniform' })).toThrow(/label/);
    expect(() => thresholdWeightedScore(0.5, 1, { kind: 'beta', a: 0, b: 1 })).toThrow(/a > 0/);
    expect(() => thresholdWeightedScore(0.5, 1, { kind: 'kernels', centers: [], width: 0.1 })).toThrow(/center/);
    expect(() => thresholdWeightedScore(0.5, 1, { kind: 'kernels', centers: [1.5], width: 0.1 })).toThrow(/\(0, 1\)/);
  });
});

describe('decisionCurve', () => {
  const probs = [0.05, 0.12, 0.3, 0.45, 0.6, 0.72, 0.2, 0.85, 0.5, 0.15];
  const lab = [0, 0, 1, 0, 1, 1, 0, 1, 1, 0];
  const dc = decisionCurve(probs, lab, [0.1, 0.2, 0.5]);
  it('net benefit, treat-all and standardized net benefit match the reference formulas', () => {
    const ref = [
      [0.45555555555555555, 0.4444444444444444, 0.9111111111111111],
      [0.45, 0.375, 0.9],
      [0.4, 0.0, 0.8],
    ];
    dc.forEach((p, i) => {
      expect(p.netBenefit).toBeCloseTo(ref[i]![0]!, 14);
      expect(p.treatAll).toBeCloseTo(ref[i]![1]!, 14);
      expect(p.standardizedNetBenefit).toBeCloseTo(ref[i]![2]!, 14);
      expect(p.treatNone).toBe(0);
    });
  });
  it('mean elementary loss = (1 − t)(prevalence − net benefit)', () => {
    for (const p of dc) {
      const loss = probs.reduce((s, c, i) => s + elementaryLoss(p.threshold, c, lab[i]!), 0) / probs.length;
      expect(loss).toBeCloseTo((1 - p.threshold) * (0.5 - p.netBenefit), 14);
    }
  });
  it('thresholdGrid is inclusive and excludes 0 and 1', () => {
    expect(thresholdGrid(0.05, 0.25, 0.05).map((v) => +v.toFixed(10))).toEqual([0.05, 0.1, 0.15, 0.2, 0.25]);
    expect(() => thresholdGrid(0, 0.5, 0.1)).toThrow();
  });
});

describe('compareThresholdWeightedScores', () => {
  it('paired difference with a bootstrap CI, reproducible by seed', () => {
    const y = [0, 1, 1, 0, 1, 0, 0, 1, 1, 0, 1, 0];
    const good = [0.1, 0.9, 0.8, 0.2, 0.7, 0.3, 0.1, 0.95, 0.6, 0.2, 0.85, 0.15];
    const bad = [0.5, 0.5, 0.4, 0.6, 0.5, 0.5, 0.4, 0.5, 0.45, 0.55, 0.5, 0.5];
    const r1 = compareThresholdWeightedScores(good, bad, y, { kind: 'uniform' }, { seed: 7 });
    const r2 = compareThresholdWeightedScores(good, bad, y, { kind: 'uniform' }, { seed: 7 });
    expect(r1).toEqual(r2);
    expect(r1.scoreA).toBeCloseTo(brierScore(y, good) / 2, 14);
    expect(r1.scoreB).toBeCloseTo(brierScore(y, bad) / 2, 14);
    expect(r1.meanDiff).toBeCloseTo(r1.scoreA - r1.scoreB, 14);
    expect(r1.meanDiff).toBeLessThan(0);
    expect(r1.ciHigh).toBeLessThan(0);
    expect(r1.ciLow).toBeLessThanOrEqual(r1.meanDiff);
    expect(r1.n).toBe(12);
    expect(r1.t.pTwoSided).toBeLessThan(0.05);
  });
  it('requires aligned inputs', () => {
    expect(() => compareThresholdWeightedScores([0.1], [0.2, 0.3], [0, 1], { kind: 'uniform' })).toThrow(/length/);
  });
});
