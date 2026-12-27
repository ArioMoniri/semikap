/**
 * Patient-level (cluster) paired bootstrap and the normal quantile.
 *
 * Cluster-bootstrap reference: an independent Python port of the same seeded
 * mulberry32 generator and resampling scheme (draw K patients with replacement,
 * mean of all their case differences), so the CI must match exactly.
 * Normal quantiles: scipy.stats.norm.ppf (SciPy 1.18.1).
 */

import { describe, expect, it } from 'vitest';
import { bootstrapDiffCI, pairedClusterBootstrap } from '../src/lib/stats/paired-tests';
import { normalQuantile } from '../src/lib/stats/normal';

const D = [0.02, 0.03, -0.01, 0.05, 0.04, 0.01, 0.0, 0.06, -0.02, 0.03, 0.02, 0.04];
const CL = ['p1', 'p1', 'p1', 'p2', 'p2', 'p3', 'p4', 'p4', 'p5', 'p6', 'p6', 'p6'];

describe('pairedClusterBootstrap', () => {
  it('matches the independent reference implementation', () => {
    const r = pairedClusterBootstrap(D, CL, 0.05, { samples: 500, seed: 99 });
    expect(r.clusters).toBe(6);
    expect(r.n).toBe(12);
    expect(r.meanDiff).toBeCloseTo(D.reduce((a, b) => a + b, 0) / 12, 14);
    expect(r.ciLow).toBeCloseTo(0.008888888888888885, 14);
    expect(r.ciHigh).toBeCloseTo(0.03307692307692307, 14);
    expect(r.pValue).toBeCloseTo(0.016, 14);
  });
  it('reduces to the case-level bootstrap when every case is its own patient', () => {
    // Zero-padded so the sorted patient order is the row order the case bootstrap uses.
    const ids = D.map((_, i) => `c${String(i).padStart(2, '0')}`);
    const a = pairedClusterBootstrap(D, ids, 0.05, { samples: 800, seed: 3 });
    const b = bootstrapDiffCI(D, 0.05, { samples: 800, seed: 3 });
    expect(a.ciLow).toBe(b.ciLow);
    expect(a.ciHigh).toBe(b.ciHigh);
    expect(a.pValue).toBe(b.pValue);
  });
  it('is wider than the case-level CI when patients contribute correlated cases', () => {
    const d = [0.1, 0.1, 0.1, 0.1, -0.05, -0.05, -0.05, -0.05, 0.02, 0.03];
    const cl = ['a', 'a', 'a', 'a', 'b', 'b', 'b', 'b', 'c', 'd'];
    const caseLevel = bootstrapDiffCI(d, 0.05, { samples: 2000, seed: 1 });
    const patient = pairedClusterBootstrap(d, cl, 0.05, { samples: 2000, seed: 1 });
    expect(patient.ciHigh - patient.ciLow).toBeGreaterThan(caseLevel.ciHigh - caseLevel.ciLow);
  });
  it('validates input', () => {
    expect(() => pairedClusterBootstrap([1, 2], ['a'], 0.05)).toThrow(/same length/);
    expect(() => pairedClusterBootstrap([1, 2], ['a', 'a'], 0.05)).toThrow(/2 patients/);
  });
});

describe('normalQuantile', () => {
  it.each([
    [0.975, 1.959963984540054],
    [0.95, 1.6448536269514722],
    [0.5, 0],
    [0.001, -3.090232306167813],
    [0.999999, 4.753424308817087],
  ])('norm.ppf(%f)', (p, ref) => {
    expect(normalQuantile(p)).toBeCloseTo(ref, 7);
  });
  it('rejects p outside (0, 1)', () => {
    expect(() => normalQuantile(0)).toThrow();
    expect(() => normalQuantile(1)).toThrow();
  });
});
