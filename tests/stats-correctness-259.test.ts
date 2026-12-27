/**
 * Correctness fixes from the evaluation and strict reviews (#259).
 *
 * Reference values:
 *  - Exact McNemar: scipy.stats.binomtest(min(b, c), b + c, 0.5).pvalue, SciPy 1.18.1.
 *  - DeLong: an independent NumPy build of DeLong 1988 (psi kernel, np.cov), with
 *    scipy.stats.norm.ppf(0.975); see the PR for the script.
 * Everything else is a property (order independence, refusal) on tiny hand-made arrays.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Box } from '../src/lib/datasets/boxes';
import { pairScoresByCase, type CaseLabel } from '../src/lib/datasets/labels';
import { auroc, thresholdMetrics } from '../src/lib/metrics/classification';
import { detectionMetrics } from '../src/lib/metrics/detection';
import { deLongTest } from '../src/lib/stats/roc-compare';
import {
  MIN_RELIABLE_CLUSTERS,
  fewClustersNote,
  mcNemarSensSpec,
  mcNemarTest,
  pairedClusterBootstrap,
  wilcoxonSignedRank,
} from '../src/lib/stats/paired-tests';

/** Correctness vectors with `b` cases right only for A and `c` right only for B. */
function discordant(b: number, c: number, concordant = 0): [number[], number[]] {
  const A: number[] = [];
  const B: number[] = [];
  const add = (a: number, bb: number, k: number) => {
    for (let i = 0; i < k; i++) {
      A.push(a);
      B.push(bb);
    }
  };
  add(1, 0, b);
  add(0, 1, c);
  add(1, 1, concordant);
  return [A, B];
}

describe('1. patient-cluster bootstrap is independent of row order', () => {
  // Values are multiples of 1/20 so per-patient sums are exact in any order.
  const d = [0.1, -0.2, 0.3, 0.05, -0.1, 0.4, 0.2, -0.05, 0.15, 0, 0.25, -0.3, 0.7, -0.6, 0.35];
  const cl = d.map((_, i) => `p${i % 6}`);
  const perm = [3, 7, 1, 12, 0, 9, 14, 5, 2, 11, 6, 13, 8, 4, 10];
  it('the same data shuffled gives the identical interval with the same seed', () => {
    const r1 = pairedClusterBootstrap(d, cl, 0.05, { seed: 7, samples: 500 });
    const r2 = pairedClusterBootstrap(perm.map((i) => d[i]!), perm.map((i) => cl[i]!), 0.05, { seed: 7, samples: 500 });
    expect([r2.ciLow, r2.ciHigh, r2.pValue]).toEqual([r1.ciLow, r1.ciHigh, r1.pValue]);
    const rev = d.map((_, i) => d.length - 1 - i);
    const r3 = pairedClusterBootstrap(rev.map((i) => d[i]!), rev.map((i) => cl[i]!), 0.05, { seed: 7, samples: 500 });
    expect([r3.ciLow, r3.ciHigh, r3.pValue]).toEqual([r1.ciLow, r1.ciHigh, r1.pValue]);
  });
});

describe('2. lesion sensitivity with no reference boxes', () => {
  it('is not estimable (NaN), not 0', () => {
    expect(detectionMetrics([], [], ['c']).lesionSensitivity).toBeNaN();
  });
});

describe('3 and 7. exact McNemar stays exact', () => {
  it('10 vs 25 gives the exact two-sided p (SciPy binomtest 0.016673847800120715)', () => {
    const r = mcNemarTest(...discordant(10, 25, 5));
    expect(r.b).toBe(10);
    expect(r.c).toBe(25);
    expect(r.method).toBe('exact');
    expect(r.pValue).toBeCloseTo(0.016673847800120715, 12);
  });
  it('equal discordant counts give p = 1 (13 vs 13)', () => {
    expect(mcNemarTest(...discordant(13, 13)).pValue).toBe(1);
  });
  it('the chi-square switch is still there when asked for', () => {
    const r = mcNemarTest(...discordant(10, 25), 0.05, { method: 'auto' });
    expect(r.method).toBe('chi-squared');
    expect(r.pValue).toBeCloseTo(r.pValueChi2, 15);
  });
  it('runs separately on reference positives (sensitivity) and negatives (specificity)', () => {
    // Positives: A finds 8 that B misses, B finds 3 that A misses, both find 4.
    // Negatives: A raises 5 false alarms B does not; 6 both clear.
    const labels: number[] = [];
    const callA: number[] = [];
    const callB: number[] = [];
    const add = (y: number, a: number, b: number, k: number) => {
      for (let i = 0; i < k; i++) {
        labels.push(y);
        callA.push(a);
        callB.push(b);
      }
    };
    add(1, 1, 0, 8);
    add(1, 0, 1, 3);
    add(1, 1, 1, 4);
    add(0, 1, 0, 5);
    add(0, 0, 0, 6);
    const r = mcNemarSensSpec(labels, callA, callB);
    expect(r.sensitivity).toMatchObject({ b: 8, c: 3, method: 'exact' });
    expect(r.sensitivity!.pValue).toBeCloseTo(0.2265625, 12);
    // On negatives "correct" means no call: B is right on the 5 where A raised an alarm.
    expect(r.specificity).toMatchObject({ b: 0, c: 5, method: 'exact' });
    expect(r.specificity!.pValue).toBeCloseTo(0.0625, 12);
  });
  it('gives null for a class that has no cases', () => {
    const r = mcNemarSensSpec([1, 1], [1, 0], [0, 1]);
    expect(r.specificity).toBeNull();
    expect(r.sensitivity).toMatchObject({ b: 1, c: 1 });
  });
});

describe('4. NaN scores are refused instead of hanging', () => {
  it('DeLong', () => {
    expect(() => deLongTest([1, 1, 0, 0], [NaN, 0.9, 0.1, 0.2], [0.5, 0.9, 0.1, 0.2])).toThrow(/not a finite number/);
  });
  it('Wilcoxon signed-rank', () => {
    expect(() => wilcoxonSignedRank([NaN, 1, 2])).toThrow(/not a finite number/);
  });
});

describe('5. duplicate case IDs are refused before pairing', () => {
  const a: CaseLabel[] = [
    { caseId: 'x', label: 1, score: 0.9 },
    { caseId: 'x', label: 1, score: 0.1 },
    { caseId: 'y', label: 0, score: 0.2 },
  ];
  const b: CaseLabel[] = [
    { caseId: 'x', label: 1, score: 0.5 },
    { caseId: 'y', label: 0, score: 0.3 },
  ];
  it('names the count and the file, not the ids', () => {
    let msg = '';
    try {
      pairScoresByCase(a, b);
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toMatch(/1 case ID appears more than once in model A's file/);
    expect(msg).not.toMatch(/\bx\b/);
    expect(() => pairScoresByCase(b, a)).toThrow(/model B's file/);
  });
});

describe('6. DeLong minimum class size and clamped interval', () => {
  it('refuses one positive case, naming the minimum', () => {
    expect(() => deLongTest([1, 0, 0, 0], [0.9, 0.1, 0.2, 0.3], [0.15, 0.1, 0.2, 0.3])).toThrow(
      /at least 2 positive and 2 negative cases/,
    );
  });
  it('a stricter minimum can be asked for', () => {
    const l = [1, 1, 1, 0, 0, 0];
    expect(() => deLongTest(l, [0.9, 0.8, 0.3, 0.1, 0.2, 0.35], [0.1, 0.2, 0.9, 0.8, 0.7, 0.3], 0.05, { minPerClass: 10 })).toThrow(
      /at least 10 positive and 10 negative cases/,
    );
  });
  it('clamps the difference interval to [-1, 1] (NumPy DeLong: -0.342349, 1.453460 unclamped)', () => {
    const r = deLongTest([1, 1, 1, 0, 0, 0], [0.9, 0.8, 0.3, 0.1, 0.2, 0.35], [0.1, 0.2, 0.9, 0.8, 0.7, 0.3]);
    expect(r.aucDiff).toBeCloseTo(0.5555555555555556, 12);
    expect(r.ciLow).toBeCloseTo(-0.34234872562945595, 6);
    expect(r.ciHigh).toBe(1);
    expect(r.pValue).toBeCloseTo(0.22525290636065332, 6);
  });
});

describe('8. a missing score is "no output", not a negative call', () => {
  it('thresholdMetrics leaves it out and counts it', () => {
    const m = thresholdMetrics([1, 1, 0], [NaN, 0.9, 0.1]);
    expect(m.noOutput).toBe(1);
    expect(m.fn).toBe(0);
    expect(m.tp).toBe(1);
    expect(m.tn).toBe(1);
    expect(m.sensitivity).toBe(1);
  });
  it('auroc leaves it out too', () => {
    // Without the NaN case: positives {0.9}, negatives {0.1, 0.95} -> AUROC 0.5.
    expect(auroc([1, 1, 0, 0], [NaN, 0.9, 0.1, 0.95])).toBeCloseTo(0.5, 12);
  });
});

describe('9. box ranking: unscored boxes and ties', () => {
  const ref: Box[] = [{ caseId: 'c', x: 0, y: 0, w: 10, h: 10 }];
  const far: Box = { caseId: 'c', x: 5, y: 5, w: 10, h: 10, score: 0.8 };
  const exact: Box = { caseId: 'c', x: 0, y: 0, w: 10, h: 10, score: 0.8 };
  it('tied boxes match the same way in any file order (higher IoU first)', () => {
    const m1 = detectionMetrics([far, exact], ref, ['c'], 0.1);
    const m2 = detectionMetrics([exact, far], ref, ['c'], 0.1);
    expect([m1.tp, m1.fp, m1.localizationErrorMean]).toEqual([1, 1, 0]);
    expect([m2.tp, m2.fp, m2.localizationErrorMean]).toEqual([1, 1, 0]);
  });
  it('a mix of scored and unscored predictions is refused', () => {
    const unscored: Box = { caseId: 'c', x: 50, y: 50, w: 5, h: 5 };
    expect(() => detectionMetrics([unscored, exact], ref, ['c'])).toThrow(/1 of 2 predicted boxes have no score/);
  });
});

describe('10. cluster bootstrap with few patients', () => {
  it('flags fewer than the minimum and says so', () => {
    const r = pairedClusterBootstrap([1, 1, 1, -1], ['a', 'a', 'a', 'b'], 0.05, { seed: 1 });
    expect(r.fewClusters).toBe(true);
    expect(fewClustersNote(r.clusters)).toMatch(/Only 2 patients/);
    expect(MIN_RELIABLE_CLUSTERS).toBe(10);
    const ok = pairedClusterBootstrap(
      Array.from({ length: 10 }, (_, i) => i / 10),
      Array.from({ length: 10 }, (_, i) => `p${i}`),
    );
    expect(ok.fewClusters).toBe(false);
    expect(fewClustersNote(10)).toBeNull();
  });
});

describe('11. audit log wording', () => {
  it('no screen or doc claims the audit log "cannot be edited"', () => {
    for (const f of [
      'src/components/MonitoringAudit.tsx',
      'src/lib/monitor/stop-rules.ts',
      'src/lib/monitor/alert-rules.ts',
      'docs/MONITORING.md',
    ]) {
      expect(readFileSync(resolve(f), 'utf8'), f).not.toMatch(/cannot be edited/);
    }
    expect(readFileSync(resolve('src/components/MonitoringAudit.tsx'), 'utf8')).toMatch(/Changes to it can be detected/);
  });
});
