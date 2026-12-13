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
  thresholdGrid,
  thresholdScorer,
  type ThresholdWeight,
} from '../src/lib/eval/decision';
import { brierScore } from '../src/lib/metrics/classification';

const CS = [0.1, 0.35, 0.8, 0.62, 0.05, 0.97];

/** ℓ_t(c, y), written out independently of the implementation. */
const elementaryLoss = (t: number, c: number, y: number) => (y === 1 ? (c < t ? 1 - t : 0) : c >= t ? t : 0);
const thresholdWeightedScore = (c: number, y: number, nu: ThresholdWeight, opts?: { method: 'numeric' }) =>
  thresholdScorer(nu, opts)(c, y);
const YS = [0, 1, 1, 0, 0, 1];

describe('thresholdWeightedScore', () => {
  it('uniform ν equals one half of the squared error (Brier / 2), per case and on average', () => {
    CS.forEach((c, i) => {
      expect(thresholdWeightedScore(c, YS[i]!, { kind: 'uniform' })).toBeCloseTo((c - YS[i]!) ** 2 / 2, 14);
      expect(thresholdWeightedScore(c, YS[i]!, { kind: 'uniform' }, { method: 'numeric' })).toBeCloseTo(
        (c - YS[i]!) ** 2 / 2,
        13,
      );
    });
    const cmp = compareThresholdWeightedScores(CS, CS, YS, { kind: 'uniform' });
    expect(cmp.scoreA).toBeCloseTo(brierScore(YS, CS) / 2, 14);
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
  it('uses a patient-level bootstrap when cases are grouped by patient', () => {
    const y = [0, 1, 1, 0, 1, 0, 0, 1];
    const a = [0.1, 0.9, 0.8, 0.2, 0.7, 0.3, 0.1, 0.95];
    const b = [0.5, 0.5, 0.4, 0.6, 0.5, 0.5, 0.4, 0.5];
    const clusters = ['p1', 'p1', 'p2', 'p2', 'p3', 'p3', 'p4', 'p4'];
    const r = compareThresholdWeightedScores(a, b, y, { kind: 'uniform' }, { clusters, seed: 5 });
    expect(r.clusters).toBe(4);
    const flat = compareThresholdWeightedScores(a, b, y, { kind: 'uniform' }, { seed: 5 });
    expect(flat.clusters).toBe(8);
    expect(r.resampling).toBe('patient-cluster');
    expect(flat.resampling).toBe('case');
    // One case per patient is the ordinary case bootstrap, and is reported as such.
    const single = compareThresholdWeightedScores(a, b, y, { kind: 'uniform' }, { clusters: clusters.map((c, i) => c + i), seed: 5 });
    expect(single.resampling).toBe('case');
    expect(r.meanDiff).toBeCloseTo(flat.meanDiff, 14);
  });
  it('scoring 2000 cases with five kernels stays fast (weights computed once per ν)', { timeout: 30_000 }, () => {
    // Issue #161: a ratio to a baseline measured here, not a wall-clock limit (400 ms failed on
    // loaded machines). The baseline is what computing the weights per case would cost: building
    // the scorer for 50 cases (both models), times 40. Scoring all 2000 cases and 200 resamples
    // measured about 1/50 of that per-case cost; it must stay under 1/4 of it.
    const nu: ThresholdWeight = { kind: 'kernels', centers: [0.05, 0.1, 0.2, 0.3, 0.5], width: 0.02 };
    const n = 2000;
    const y = Array.from({ length: n }, (_, i) => i % 2);
    const p = Array.from({ length: n }, (_, i) => ((i * 7919) % 1000) / 1000);
    const fastest = (run: () => unknown) => {
      let best = Infinity;
      for (let i = 0; i < 2; i++) {
        const t0 = performance.now();
        run();
        best = Math.min(best, performance.now() - t0);
      }
      return best;
    };
    const compare = fastest(() => compareThresholdWeightedScores(p, p.map((v) => 1 - v), y, nu, { samples: 200 }));
    const perCase50 = fastest(() => {
      for (let i = 0; i < 50; i++) {
        thresholdScorer(nu)(p[i]!, y[i]!);
        thresholdScorer(nu)(1 - p[i]!, y[i]!);
      }
    });
    // Per-case weights for all 2000 cases would cost 40 times perCase50.
    expect(compare).toBeLessThan((40 * perCase50) / 4);
  });
  it('requires aligned inputs', () => {
    expect(() => compareThresholdWeightedScores([0.1], [0.2, 0.3], [0, 1], { kind: 'uniform' })).toThrow(/length/);
  });
});
