/**
 * Embedding drift: MMD² with an RBF kernel (median heuristic) and a permutation
 * test, a domain classifier with cross-validated AUC, and per-component KS after
 * PCA. Reference values from NumPy 2.5.3, SciPy 1.18.1 and scikit-learn 1.9.1
 * (the script is reproduced in the comments of each block).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  EMBEDDING_DRIFT_DEFAULTS,
  domainClassifierTest,
  embeddingDrift,
  ksPcaTest,
  medianHeuristic,
  mmd2Unbiased,
  mmdPermutationTest,
  pcaTopK,
} from '../src/lib/monitor/embedding-drift';
import { fromRows, type Embeddings } from '../src/lib/foundation/eval/linalg';
import { buildMonitoringReport } from '../src/lib/monitor/report';
import { parseMonitorNdjson } from '../src/lib/monitor/schema';
import { generateHtmlReport } from '../src/lib/benchmark/report';

// Deterministic fixtures, reproduced in Python:
//   X[i][j] = sin(0.37 (i+1)(j+1)) + 0.1 cos(1.7 i + j),            i < 40, j < 6
//   Y[i][j] = sin(0.29 (i+1)(j+2)) + 0.3 + 0.1 cos(1.1 i − j),      i < 30, j < 6
function refData(n = 40, d = 6): Embeddings {
  return fromRows(Array.from({ length: n }, (_, i) => Array.from({ length: d }, (_, j) => Math.sin(0.37 * (i + 1) * (j + 1)) + 0.1 * Math.cos(1.7 * i + j))));
}
function curData(n = 30, d = 6): Embeddings {
  return fromRows(Array.from({ length: n }, (_, i) => Array.from({ length: d }, (_, j) => Math.sin(0.29 * (i + 1) * (j + 2)) + 0.3 + 0.1 * Math.cos(1.1 * i - j))));
}

/** Seeded Gaussian rows (mulberry32 + Box–Muller), mean shifted by `shift` in every dimension. */
function gaussian(n: number, d: number, seed: number, shift = 0): Embeddings {
  let s = seed >>> 0;
  const u = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const data = new Float64Array(n * d);
  for (let i = 0; i < n * d; i++) {
    const r = Math.sqrt(-2 * Math.log(u() + 1e-12));
    data[i] = r * Math.cos(2 * Math.PI * u()) + shift;
  }
  return { n, d, data };
}

describe('MMD² with an RBF kernel', () => {
  // sigma = median(pdist(vstack([X, Y]))); k = exp(-||x-y||² / (2 sigma²)); unbiased MMD²_u.
  it('uses the median pairwise distance of the pooled sample as bandwidth', () => {
    expect(medianHeuristic(refData(), curData())).toBeCloseTo(2.510980778942303, 12);
  });

  it('matches the unbiased estimator computed with NumPy', () => {
    const X = refData();
    const Y = curData();
    expect(mmd2Unbiased(X, Y, medianHeuristic(X, Y))).toBeCloseTo(0.021046656813097364, 12);
  });

  it('is symmetric and near zero for two samples of one distribution', () => {
    const X = gaussian(60, 8, 1);
    const Y = gaussian(60, 8, 2);
    const s = medianHeuristic(X, Y);
    expect(mmd2Unbiased(X, Y, s)).toBeCloseTo(mmd2Unbiased(Y, X, s), 14);
    expect(Math.abs(mmd2Unbiased(X, Y, s))).toBeLessThan(0.02);
  });

  it('refuses windows of different widths', () => {
    expect(() => mmd2Unbiased(gaussian(10, 3, 1), gaussian(10, 4, 2), 1)).toThrow(/width/);
  });
});

describe('MMD permutation test', () => {
  it('does not flag two samples of one distribution', () => {
    const r = mmdPermutationTest(gaussian(80, 8, 11), gaussian(80, 8, 12), { permutations: 200, seed: 7 });
    expect(r.pValue).toBeGreaterThan(0.05);
    expect(r.permutations).toBe(200);
  });

  it('flags a mean shift with the smallest attainable p-value', () => {
    const r = mmdPermutationTest(gaussian(80, 8, 11), gaussian(80, 8, 12, 0.8), { permutations: 200, seed: 7 });
    expect(r.pValue).toBeCloseTo(1 / 201, 12);
    expect(r.mmd2).toBeGreaterThan(r.nullQuantile95);
  });

  it('is reproducible for a seed', () => {
    const X = gaussian(50, 5, 3);
    const Y = gaussian(50, 5, 4, 0.15);
    const a = mmdPermutationTest(X, Y, { permutations: 300, seed: 42 });
    const b = mmdPermutationTest(X, Y, { permutations: 300, seed: 42 });
    expect(b.pValue).toBe(a.pValue);
    expect(b.nullQuantile95).toBe(a.nullQuantile95);
  });

  it('caps the permutation count', () => {
    const r = mmdPermutationTest(gaussian(20, 3, 1), gaussian(20, 3, 2), { permutations: 10_000_000, seed: 1 });
    expect(r.permutations).toBe(EMBEDDING_DRIFT_DEFAULTS.maxPermutations);
    expect(r.capped).toBe(true);
    expect(r.pValue).toBeGreaterThanOrEqual(1 / (EMBEDDING_DRIFT_DEFAULTS.maxPermutations + 1));
  });

  it('subsamples windows above the size cap, reproducibly', () => {
    const r = mmdPermutationTest(gaussian(130, 4, 1), gaussian(90, 4, 2), { permutations: 50, seed: 3, maxPerWindow: 64 });
    expect(r.nReference).toBe(64);
    expect(r.nCurrent).toBe(64);
    expect(r.subsampled).toBe(true);
    const again = mmdPermutationTest(gaussian(130, 4, 1), gaussian(90, 4, 2), { permutations: 50, seed: 3, maxPerWindow: 64 });
    expect(again.mmd2).toBe(r.mmd2);
  });

  it('reports progress', () => {
    const seen: number[] = [];
    mmdPermutationTest(gaussian(20, 3, 1), gaussian(20, 3, 2), { permutations: 100, seed: 1, onProgress: (d) => seen.push(d) });
    expect(seen.at(-1)).toBe(100);
  });
});

describe('PCA', () => {
  // U, S, Vt = svd(Z − mean); var = S² / (N − 1)
  it('matches the leading variances from an SVD', () => {
    const X = refData();
    const Y = curData();
    const pooled = fromRows([...Array.from({ length: 40 }, (_, i) => Array.from(X.data.subarray(i * 6, i * 6 + 6))), ...Array.from({ length: 30 }, (_, i) => Array.from(Y.data.subarray(i * 6, i * 6 + 6)))]);
    const p = pcaTopK(pooled, 3, { seed: 1 });
    expect(p.variances[0]).toBeCloseTo(0.6638870065511395, 10);
    expect(p.variances[1]).toBeCloseTo(0.5754148203963442, 10);
    expect(p.variances[2]).toBeCloseTo(0.534887460905131, 10);
    expect(p.totalVariance).toBeCloseTo(3.213278399164997, 10);
  });

  it('finds orthonormal components of a high-dimensional sample', () => {
    const e = gaussian(200, 64, 5);
    // Stretch the first three axes so the leading components are well separated.
    for (let i = 0; i < e.n; i++) {
      e.data[i * 64] *= 6;
      e.data[i * 64 + 1] *= 4;
      e.data[i * 64 + 2] *= 3;
    }
    const p = pcaTopK(e, 3, { seed: 2 });
    for (let a = 0; a < 3; a++) {
      for (let b = 0; b < 3; b++) {
        let dot = 0;
        for (let j = 0; j < 64; j++) dot += p.components[a * 64 + j]! * p.components[b * 64 + j]!;
        expect(dot).toBeCloseTo(a === b ? 1 : 0, 8);
      }
      expect(Math.abs(p.components[a * 64 + a]!)).toBeGreaterThan(0.95);
    }
    expect(p.variances[0]).toBeGreaterThan(p.variances[1]!);
  });
});

describe('Kolmogorov–Smirnov per principal component', () => {
  // P = (Z − mean) @ Vt[:3].T; ks_2samp(P[:40, c], P[40:, c], method="exact")
  it('matches SciPy on the projections, with a Bonferroni adjustment', () => {
    const r = ksPcaTest(refData(), curData(), { components: 3, seed: 1 });
    expect(r.components).toHaveLength(3);
    expect(r.components[0]!.d).toBeCloseTo(0.6916666666666667, 12);
    expect(r.components[0]!.p).toBeCloseTo(2.4692897318124788e-8, 15);
    expect(r.components[1]!.d).toBeCloseTo(0.06666666666666676, 12);
    expect(r.components[2]!.d).toBeCloseTo(0.23333333333333328, 12);
    expect(r.components[2]!.p).toBeCloseTo(0.27124368406521887, 10);
    expect(r.components[2]!.pAdjusted).toBeCloseTo(Math.min(1, 3 * 0.27124368406521887), 10);
    expect(r.components[1]!.pAdjusted).toBe(1);
    expect(r.minPAdjusted).toBeCloseTo(3 * 2.4692897318124788e-8, 15);
  });
});

describe('domain classifier', () => {
  // 3 principal components of the pooled sample; folds dealt per class in input order
  // (item k of a class goes to fold k mod 5); StandardScaler on the training split;
  // LogisticRegression(C = 1 / (λ n_train)), λ = 0.01; roc_auc_score on out-of-fold scores.
  it('matches scikit-learn on fixed folds', () => {
    const r = domainClassifierTest(refData(), curData(), { components: 3, lambda: 1e-2, folds: 5, shuffle: false, seed: 1 });
    expect(r.auc).toBeCloseTo(0.8258333333333334, 9);
    expect(r.folds).toBe(5);
    expect(r.components).toBe(3);
    expect(r.low).toBeLessThan(r.auc);
    expect(r.high).toBeGreaterThan(r.auc);
    expect(r.pValue).toBeLessThan(0.001);
  });

  it('gives an AUC near 0.5 when nothing changed and near 1 for a clear shift', () => {
    const same = domainClassifierTest(gaussian(80, 16, 21), gaussian(80, 16, 22), { seed: 3 });
    expect(same.auc).toBeGreaterThan(0.3);
    expect(same.auc).toBeLessThan(0.7);
    expect(same.pValue).toBeGreaterThan(0.01);
    const moved = domainClassifierTest(gaussian(80, 16, 21), gaussian(80, 16, 22, 1), { seed: 3 });
    expect(moved.auc).toBeGreaterThan(0.95);
  });

  it('is reproducible for a seed', () => {
    const a = domainClassifierTest(gaussian(40, 8, 1), gaussian(40, 8, 2, 0.3), { seed: 9 });
    const b = domainClassifierTest(gaussian(40, 8, 1), gaussian(40, 8, 2, 0.3), { seed: 9 });
    expect(b.auc).toBe(a.auc);
  });
});

describe('embeddingDrift', () => {
  it('raises embedding-layer alarms for a shift and none for an unchanged sample', () => {
    const shifted = embeddingDrift(gaussian(80, 16, 31), gaussian(80, 16, 32, 0.8), { permutations: 200, seed: 5 });
    const methods = shifted.alarms.filter((a) => a.severity === 'alarm').map((a) => a.method).sort();
    expect(methods).toEqual(['domain-classifier', 'ks-pca', 'mmd']);
    for (const a of shifted.alarms) {
      expect(a.layer).toBe('embedding');
      expect(a.message).toMatch(/reference|current/);
    }
    const same = embeddingDrift(gaussian(80, 16, 31), gaussian(80, 16, 32), { permutations: 200, seed: 5 });
    expect(same.alarms.filter((a) => a.severity === 'alarm')).toEqual([]);
    expect(same.parameters.permutations).toBe(200);
  });

  it('returns a two-dimensional projection for the chart', () => {
    const r = embeddingDrift(gaussian(30, 5, 1), gaussian(25, 5, 2), { permutations: 20, seed: 1 });
    expect(r.projection.reference).toHaveLength(30 * 2);
    expect(r.projection.current).toHaveLength(25 * 2);
    expect(r.nReference).toBe(30);
    expect(r.nCurrent).toBe(25);
    expect(r.d).toBe(5);
  });

  it('refuses mismatched widths and windows that are too small', () => {
    expect(() => embeddingDrift(gaussian(30, 5, 1), gaussian(30, 6, 2))).toThrow(/width/);
    expect(() => embeddingDrift(gaussian(5, 5, 1), gaussian(30, 5, 2))).toThrow(/at least/);
  });

  it('labels its alarms with the model and set names when given', () => {
    const r = embeddingDrift(gaussian(40, 6, 1), gaussian(40, 6, 2, 1), { permutations: 50, seed: 1, model: 'Toy encoder', reference: 'Jan', current: 'Feb' });
    expect(r.alarms.some((a) => a.field === 'Toy encoder' && a.message.includes('Feb'))).toBe(true);
  });
});

describe('monitoring report with embedding drift', () => {
  const sample = parseMonitorNdjson(readFileSync('examples/monitoring/sample.ndjson', 'utf8')).records;

  it('merges embedding alarms into the drift alarms and the HTML report', () => {
    const emb = embeddingDrift(gaussian(40, 6, 1), gaussian(40, 6, 2, 1), { permutations: 50, seed: 1, model: 'Toy encoder' });
    const report = buildMonitoringReport(sample, { generatedAt: '2026-12-07T00:00:00Z', embeddingDrift: emb });
    expect(report.embeddingDrift).toBe(emb);
    const layers = new Set(report.drift!.alarms.map((a) => a.layer));
    expect(layers.has('embedding')).toBe(true);
    const plain = buildMonitoringReport(sample, { generatedAt: '2026-12-07T00:00:00Z' });
    expect(report.drift!.alarms.length).toBe(plain.drift!.alarms.length + emb.alarms.length);
    const html = generateHtmlReport({ profileName: 'x', generatedAt: report.generatedAt, records: [], summary: [], monitoring: report });
    expect(html).toContain('Embedding drift');
    expect(html).toContain('MMD');
  });
});

describe('embedding alarms say what they compared (#57)', () => {
  it('MMD compares its permutation p-value with α, not MMD² with the null 95th percentile', () => {
    // A clear shift: MMD² is far above the null 95th percentile, but with 200
    // permutations p cannot go below 1/201 ≈ 0.005, so α = 0.001 raises nothing.
    const X = gaussian(80, 16, 31);
    const Y = gaussian(80, 16, 32, 0.8);
    const strict = embeddingDrift(X, Y, { permutations: 200, seed: 5, alpha: 0.001, pWarning: 0.002 });
    expect(strict.mmd.mmd2).toBeGreaterThan(strict.mmd.nullQuantile95);
    expect(strict.alarms.find((a) => a.method === 'mmd')).toBeUndefined();
    const usual = embeddingDrift(X, Y, { permutations: 200, seed: 5 });
    const mmd = usual.alarms.find((a) => a.method === 'mmd')!;
    expect(mmd).toMatchObject({ severity: 'alarm', compared: 'p-value', threshold: usual.parameters.alpha, statisticName: 'MMD²' });
    expect(mmd.pValue).toBe(usual.mmd.pValue);
  });

  it('the domain classifier records both conditions: AUC against its bar and p against α', () => {
    const r = embeddingDrift(gaussian(80, 16, 31), gaussian(80, 16, 32, 0.8), { permutations: 200, seed: 5 });
    const a = r.alarms.find((x) => x.method === 'domain-classifier')!;
    expect(a).toMatchObject({ compared: 'statistic', statisticName: 'AUC', threshold: r.parameters.aucAlarm, alpha: r.parameters.alpha });
    expect(a.pValue).toBe(r.classifier.pValue);
    expect(a.message).toMatch(/alarm when AUC ≥ 0\.7 and p < α = 0\.01/);
  });
});
