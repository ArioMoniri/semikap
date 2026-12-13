/*
 * Label statistics across cases (#134): labelSummary, coOccurrence and
 * rankedPairs, from stored BenchmarkRecord.segmentation[] only.
 *
 * The records in this file are made up and tiny on purpose: every expected
 * number is worked out by hand in the comments next to it. The Playwright
 * spec (e2e/label-insights.spec.ts) checks the same figures on records whose
 * volumes come from masks of a real CT.
 */
import { describe, expect, it } from 'vitest';
import {
  REFERENCE,
  coOccurrence,
  labelSources,
  labelSummary,
  rankedPairs,
  sortedQuantile,
} from '../src/lib/insights/label-stats';
import { quantile } from '../src/lib/plots/kit';
import type { SegMetrics } from '../src/lib/metrics/segmentation';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';

type Vol = { ref: number; pred?: number; refMl?: number; predMl?: number };

function seg(label: number, v: Vol): SegMetrics {
  return {
    label,
    dice: 0.8,
    iou: 0.7,
    precision: 0.8,
    recall: 0.8,
    f1: 0.8,
    tp: 1,
    fp: 0,
    fn: 0,
    refVoxels: v.ref,
    predVoxels: v.pred ?? v.ref,
    volumeDiffMl: 0,
    ...(v.refMl !== undefined ? { refVolumeMl: v.refMl } : {}),
    ...(v.predMl !== undefined ? { predVolumeMl: v.predMl } : {}),
    volumetricSimilarity: 1,
    hd95Mm: 1,
    assdMm: 1,
  };
}

let n = 0;
function rec(
  caseId: string,
  model: string,
  labels: Record<number, Vol>,
  extra: Partial<BenchmarkRecord['case']> = {}
): BenchmarkRecord {
  return {
    schema: 'tamias.benchmark.v1',
    id: `r${n++}`,
    profileId: 'p',
    datasetName: 'set.csv',
    task: 'segmentation',
    model: { name: model, version: '1', sha256: '' },
    case: { caseId, imageName: caseId, ...extra },
    runtime: { provider: 'wasm', inferMs: 1, totalMs: 1 },
    segmentation: Object.entries(labels).map(([l, v]) => seg(Number(l), v)),
    createdAt: '2026-12-13T00:00:00Z',
    appVersion: 'test',
  };
}

/** mL = voxels / 10 throughout, so a hand check of either unit is easy. */
const ml = (vox: number): Vol => ({ ref: vox, refMl: vox / 10 });

/*
 * Five cases, label 1 present in all with volumes 2, 4, 6, 8, 100 mL;
 * label 2 present in c1 and c2 only; label 3 scored everywhere, present nowhere.
 */
const FIVE: BenchmarkRecord[] = [
  rec('c1', 'A', { 1: ml(20), 2: ml(50), 3: ml(0) }),
  rec('c2', 'A', { 1: ml(40), 2: ml(70), 3: ml(0) }),
  rec('c3', 'A', { 1: ml(60), 2: ml(0), 3: ml(0) }),
  rec('c4', 'A', { 1: ml(80), 2: ml(0), 3: ml(0) }),
  rec('c5', 'A', { 1: ml(1000), 2: ml(0), 3: ml(0) }),
];

describe('labelSummary', () => {
  it('gives present, share, median, 10th and 90th percentile, min, max and outliers, as worked out by hand', () => {
    const s = labelSummary(FIVE, REFERENCE);
    expect(s.cases).toBe(5);
    expect(s.labels.map((l) => l.label)).toEqual([1, 2, 3]);
    const one = s.labels[0]!;
    expect(one.unit).toBe('mL');
    expect(one.present).toBe(5);
    expect(one.share).toBe(1);
    // Sorted 2, 4, 6, 8, 100. Linear interpolation between ranks (numpy's default):
    // position (n − 1)·p = 4p. Median at 2 → 6. p10 at 0.4 → 2 + 0.4·2 = 2.8.
    // p90 at 3.6 → 8 + 0.6·92 = 63.2. Q1 at 1 → 4, Q3 at 3 → 8, IQR 4,
    // fences 4 − 6 = −2 and 8 + 6 = 14: only 100 (c5) is beyond.
    expect(one.median).toBe(6);
    expect(one.p10).toBeCloseTo(2.8, 12);
    expect(one.p90).toBeCloseTo(63.2, 12);
    expect(one.q1).toBe(4);
    expect(one.q3).toBe(8);
    expect(one.min).toBe(2);
    expect(one.max).toBe(100);
    expect(one.fences).toEqual([-2, 14]);
    expect(one.outliers).toEqual([{ caseId: 'c5', value: 100 }]);
    expect(s.outlierCases).toEqual(['c5']);

    const two = s.labels[1]!;
    expect(two.present).toBe(2);
    expect(two.share).toBeCloseTo(2 / 5, 12);
    // 5 and 7 mL: median 6; p10 at 0.1 → 5.2; p90 at 0.9 → 6.8.
    expect(two.median).toBe(6);
    expect(two.p10).toBeCloseTo(5.2, 12);
    expect(two.p90).toBeCloseTo(6.8, 12);
    // Fewer than 4 cases: no outlier rule.
    expect(two.fences).toBeNull();
    expect(two.outliers).toEqual([]);
    // Absent cases are left out of the values but counted in the share's denominator.
    expect(two.values.map((v) => v.caseId)).toEqual(['c1', 'c2']);
  });

  it('a label scored everywhere and present nowhere has 0 present and no figures', () => {
    const three = labelSummary(FIVE, REFERENCE).labels[2]!;
    expect(three.present).toBe(0);
    expect(three.share).toBe(0);
    expect(three.values).toEqual([]);
    for (const k of ['median', 'p10', 'p90', 'min', 'max'] as const) expect(three[k]).toBeNaN();
    expect(three.outliers).toEqual([]);
  });

  it('records without mL fall back to voxels for the whole label, and say how many', () => {
    const recs = [
      rec('c1', 'A', { 1: ml(20), 2: ml(10) }),
      rec('c2', 'A', { 1: { ref: 40 }, 2: ml(30) }),
      rec('c3', 'A', { 1: ml(60), 2: { ref: 0 } }),
    ];
    const s = labelSummary(recs, REFERENCE);
    const [one, two] = s.labels;
    // c2 has no mL for label 1: label 1 is in voxels, c1 and c3 too (never 2 mL next to 40 voxels).
    expect(one!.unit).toBe('voxels');
    expect(one!.lackingMl).toBe(1);
    expect(one!.values.map((v) => v.value)).toEqual([20, 40, 60]);
    expect(one!.median).toBe(40);
    // Label 2: c3 has 0 voxels and no mL; 0 voxels is 0 mL, so label 2 stays in mL.
    expect(two!.unit).toBe('mL');
    expect(two!.lackingMl).toBe(0);
    expect(two!.present).toBe(2);
    expect(two!.values.map((v) => v.value)).toEqual([1, 3]);
  });

  it('imported scores with no volume count as "no volume", not as absent', () => {
    const recs = [
      rec('c1', 'A', { 1: { ref: NaN, pred: NaN } }),
      rec('c2', 'A', { 1: { ref: NaN, pred: NaN } }),
    ];
    const one = labelSummary(recs, REFERENCE).labels[0]!;
    expect(one.cases).toBe(2);
    expect(one.present).toBe(0);
    expect(one.noValue).toBe(2);
    expect(one.unit).toBe('voxels');
  });

  it('two models over the same three cases count the reference once per case', () => {
    const recs = [
      rec('case1', 'A', { 1: { ref: 10, pred: 12, refMl: 1, predMl: 1.2 } }, { caseKey: 'k1' }),
      rec('case2', 'A', { 1: { ref: 20, pred: 25, refMl: 2, predMl: 2.5 } }, { caseKey: 'k2' }),
      rec('case3', 'A', { 1: { ref: 0, pred: 3, refMl: 0, predMl: 0.3 } }, { caseKey: 'k3' }),
      rec('case1', 'B', { 1: { ref: 10, pred: 8, refMl: 1, predMl: 0.8 } }, { caseKey: 'k1' }),
      rec('case2', 'B', { 1: { ref: 20, pred: 0, refMl: 2, predMl: 0 } }, { caseKey: 'k2' }),
      // Same case key, another case id (renamed in a second import): still one case.
      rec('third', 'B', { 1: { ref: 0, pred: 0, refMl: 0, predMl: 0 } }, { caseKey: 'k3' }),
    ];
    const ref = labelSummary(recs, REFERENCE);
    expect(ref.cases).toBe(3);
    expect(ref.labels[0]!.present).toBe(2);
    expect(ref.labels[0]!.values).toEqual([
      { caseId: 'case1', value: 1 },
      { caseId: 'case2', value: 2 },
    ]);
    // A model's own predicted volumes.
    const a = labelSummary(recs, 'A@1');
    expect(a.cases).toBe(3);
    expect(a.labels[0]!.present).toBe(3);
    expect(a.labels[0]!.values.map((v) => v.value)).toEqual([1.2, 2.5, 0.3]);
    const b = labelSummary(recs, 'B@1');
    expect(b.labels[0]!.present).toBe(1);
    expect(b.labels[0]!.median).toBe(0.8);
    expect(labelSources(recs)).toEqual(['A@1', 'B@1']);
  });

  it('records with no segmentation give no cases and no labels', () => {
    const cls: BenchmarkRecord = {
      ...rec('c1', 'A', {}),
      task: 'classification',
      segmentation: undefined,
    };
    expect(labelSummary([cls], REFERENCE)).toMatchObject({ cases: 0, labels: [] });
    expect(labelSources([cls])).toEqual([]);
  });

  it('is memoised on the records array and the source', () => {
    expect(labelSummary(FIVE, REFERENCE)).toBe(labelSummary(FIVE, REFERENCE));
    expect(labelSummary(FIVE, 'A@1')).not.toBe(labelSummary(FIVE, REFERENCE));
    expect(labelSummary([...FIVE], REFERENCE)).not.toBe(labelSummary(FIVE, REFERENCE));
  });
});

describe('sortedQuantile', () => {
  it("gives the same numbers as the chart kit's quantile", () => {
    const values = Array.from({ length: 37 }, (_, i) => ((i * 7919) % 101) / 3);
    const sorted = [...values].sort((a, b) => a - b);
    for (const p of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1])
      expect(sortedQuantile(sorted, p)).toBe(quantile(values, p));
    expect(sortedQuantile([], 0.5)).toBeNaN();
  });
});

describe('coOccurrence', () => {
  it('gives row-conditional shares with counts; the diagonal is the present count', () => {
    const co = coOccurrence(FIVE, REFERENCE);
    expect(co.labels).toEqual([1, 2, 3]);
    const s = labelSummary(FIVE, REFERENCE);
    co.labels.forEach((_, i) => expect(co.both[i]![i]).toBe(s.labels[i]!.present));
    // Of the 5 cases with label 1, 2 (c1, c2) have label 2: 2 / 5.
    expect(co.both[0]![1]).toBe(2);
    expect(co.share[0]![1]).toBeCloseTo(0.4, 12);
    // Of the 2 cases with label 2, both have label 1: 1.
    expect(co.share[1]![0]).toBe(1);
    // Label 3 is in no case: its row has no shares; its column is 0.
    expect(co.share[2]).toEqual([null, null, null]);
    expect(co.share[0]![2]).toBe(0);
  });

  it('ranks ordered pairs, strongest first', () => {
    const pairs = rankedPairs(coOccurrence(FIVE, REFERENCE));
    // Rows with cases: label 1 (→2: 0.4, →3: 0) and label 2 (→1: 1, →3: 0).
    expect(pairs.map((p) => [p.from, p.to, p.share])).toEqual([
      [2, 1, 1],
      [1, 2, 0.4],
      // Equal shares: the row with more cases first.
      [1, 3, 0],
      [2, 3, 0],
    ]);
    expect(pairs[0]).toMatchObject({ both: 2, of: 2 });
  });
});

describe('cost', () => {
  it('summarises 50,000 records well under 200 ms', () => {
    const big: BenchmarkRecord[] = [];
    for (let i = 0; i < 25_000; i++)
      for (const m of ['A', 'B'])
        big.push(
          rec(`case${i}`, m, {
            1: ml(100 + (i % 97)),
            2: ml(i % 3 === 0 ? 0 : 50 + (i % 13)),
            3: ml(i % 5 === 0 ? 7 : 0),
            4: ml(1 + (i % 7)),
          })
        );
    // Processor time of this test's process, best of five runs, each on a new
    // array (the memo is per array, so each run does the whole work). Processor
    // time, not the clock: on a machine shared with other jobs the clock also
    // counts the time this process waited for a core. The first run also pays
    // for collecting the garbage that building the fixture left.
    const cpu: number[] = [];
    const wall: number[] = [];
    for (let k = 0; k < 5; k++) {
      const records = [...big];
      const [c0, t0] = [process.cpuUsage(), performance.now()];
      const s = labelSummary(records, REFERENCE);
      const co = coOccurrence(records, REFERENCE);
      const used = process.cpuUsage(c0);
      wall.push(performance.now() - t0);
      cpu.push((used.user + used.system) / 1000);
      expect(s.cases).toBe(25_000);
      expect(co.both[0]![0]).toBe(25_000);
    }
    const ms = (xs: number[]) => xs.map((x) => x.toFixed(0)).join(', ');
    expect(Math.min(...cpu), `processor ${ms(cpu)} ms; clock ${ms(wall)} ms`).toBeLessThan(200);
  });
});
