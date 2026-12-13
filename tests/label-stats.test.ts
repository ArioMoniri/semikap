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
  type LabelNamer,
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
  extra: Partial<BenchmarkRecord['case']> = {},
  more: Partial<BenchmarkRecord> = {}
): BenchmarkRecord {
  return {
    ...more,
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

/** One label, one case per value (in mL), ids c1, c2, … */
const oneLabel = (mls: number[]) => mls.map((v, i) => rec(`c${i + 1}`, 'A', { 1: ml(v * 10) }));

describe('labelSummary', () => {
  it('gives present, share, median, min, max and outliers, as worked out by hand', () => {
    const s = labelSummary(FIVE, REFERENCE);
    expect(s.cases).toBe(5);
    expect(s.labels.map((l) => l.name)).toEqual(['Label 1', 'Label 2', 'Label 3']);
    const one = s.labels[0]!;
    expect(one.unit).toBe('mL');
    expect(one.present).toBe(5);
    expect(one.known).toBe(5);
    expect(one.share).toBe(1);
    // Sorted 2, 4, 6, 8, 100. Linear interpolation between ranks (numpy's default):
    // position (n − 1)·p = 4p. Median at 2 → 6. Q1 at 1 → 4, Q3 at 3 → 8, IQR 4,
    // fences 4 − 6 = −2 and 8 + 6 = 14: 100 (c5) is beyond, and above 2 × the median (12).
    expect(one.median).toBe(6);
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
    expect(two.median).toBe(6);
    // Fewer than 4 cases: no outlier rule.
    expect(two.fences).toBeNull();
    expect(two.outliers).toEqual([]);
    // Absent cases are left out of the sizes but counted in the share's denominator.
    expect(two.sizes.map((v) => v.caseId)).toEqual(['c1', 'c2']);
  });

  it('gives the 10th and 90th percentile only from 10 cases with a size', () => {
    // 5 cases: not shown.
    const five = labelSummary(FIVE, REFERENCE).labels[0]!;
    expect(five.p10).toBeNaN();
    expect(five.p90).toBeNaN();
    // 9 cases: still not; median, smallest and largest stay.
    const nine = labelSummary(oneLabel([1, 2, 3, 4, 5, 6, 7, 8, 9]), REFERENCE).labels[0]!;
    expect(nine.p10).toBeNaN();
    expect(nine.median).toBe(5);
    expect([nine.min, nine.max]).toEqual([1, 9]);
    // 12 cases 1 … 12: position 11p. p10 at 1.1 → 2 + 0.1 = 2.1; p90 at 9.9 → 10 + 0.9 = 10.9.
    const twelve = labelSummary(oneLabel([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), REFERENCE).labels[0]!;
    expect(twelve.p10).toBeCloseTo(2.1, 12);
    expect(twelve.p90).toBeCloseTo(10.9, 12);
    expect(twelve.median).toBe(6.5);
  });

  it('flags a case only beyond the fences and outside half to twice the median', () => {
    const at = (mls: number[]) => labelSummary(oneLabel(mls), REFERENCE).labels[0]!.outliers.map((o) => o.value);
    const nines = Array<number>(9).fill(10);
    // IQR 0, so 11 and 14 are beyond the fences, but within 5 to 20 (half to twice the median 10): a tight label is not flagged.
    expect(at([...nines.slice(0, 8), 11, 14])).toEqual([]);
    // 25 is above twice the median: flagged.
    expect(at([...nines, 25])).toEqual([25]);
    // Low side: 6 is within half the median, 4 is below it.
    expect(at([...nines, 6])).toEqual([]);
    expect(at([...nines, 4])).toEqual([4]);
  });

  it('a label scored everywhere and present nowhere has 0 present and no figures', () => {
    const three = labelSummary(FIVE, REFERENCE).labels[2]!;
    expect(three.present).toBe(0);
    expect(three.share).toBe(0);
    expect(three.sizes).toEqual([]);
    for (const k of ['median', 'p10', 'p90', 'min', 'max'] as const) expect(three[k]).toBeNaN();
    expect(three.outliers).toEqual([]);
  });

  it('keeps mL for the rows that have it; rows without mL count as present but have no size', () => {
    const recs = [
      rec('c1', 'A', { 1: ml(20), 2: { ref: 10 } }),
      rec('c2', 'A', { 1: { ref: 40 }, 2: { ref: 30 } }),
      rec('c3', 'A', { 1: ml(60), 2: { ref: 0 } }),
    ];
    const [one, two] = labelSummary(recs, REFERENCE).labels;
    // c2 has no mL for label 1: label 1 stays in mL, c2 counts for the share but has no size.
    expect(one!.unit).toBe('mL');
    expect(one!.lackingMl).toBe(1);
    expect(one!.present).toBe(3);
    expect(one!.share).toBe(1);
    expect(one!.sizes.map((v) => v.value)).toEqual([2, 6]);
    expect(one!.median).toBe(4);
    // Label 2 has no mL in any row: voxels, said to be possibly of different sizes.
    expect(two!.unit).toBe('voxels');
    expect(two!.lackingMl).toBe(0);
    expect(two!.present).toBe(2);
    expect(two!.sizes.map((v) => v.value)).toEqual([10, 30]);
  });

  it('rows with no stored volume are left out of the share and are not "lacking mL"', () => {
    const scored = Array.from({ length: 10 }, (_, i) => rec(`s${i}`, 'A', { 1: ml(10 + i) }));
    const imported = Array.from({ length: 10 }, (_, i) => rec(`i${i}`, 'A', { 1: { ref: NaN, pred: NaN } }));
    const one = labelSummary([...scored, ...imported], REFERENCE).labels[0]!;
    expect(one.cases).toBe(20);
    expect(one.noValue).toBe(10);
    expect(one.known).toBe(10);
    expect(one.present).toBe(10);
    // 10 of the 10 cases with a stored volume, not 10 of 20.
    expect(one.share).toBe(1);
    expect(one.lackingMl).toBe(0);
    expect(one.unit).toBe('mL');

    const none = labelSummary(imported, REFERENCE).labels[0]!;
    expect(none.known).toBe(0);
    expect(none.present).toBe(0);
    expect(none.share).toBeNaN();
    expect(none.lackingMl).toBe(0);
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
    expect(ref.refConflicts).toBe(0);
    expect(ref.labels[0]!.present).toBe(2);
    expect(ref.labels[0]!.sizes).toEqual([
      { caseId: 'case1', value: 1 },
      { caseId: 'case2', value: 2 },
    ]);
    const a = labelSummary(recs, 'A@1');
    expect(a.cases).toBe(3);
    expect(a.labels[0]!.present).toBe(3);
    expect(a.labels[0]!.sizes.map((v) => v.value)).toEqual([1.2, 2.5, 0.3]);
    const b = labelSummary(recs, 'B@1');
    expect(b.labels[0]!.present).toBe(1);
    expect(b.labels[0]!.median).toBe(0.8);
    expect(labelSources(recs)).toEqual(['A@1', 'B@1']);
  });

  it("a model's case uses its last record", () => {
    const recs = [rec('c1', 'A', { 1: { ref: 10, pred: 10, refMl: 1, predMl: 1 } }), rec('c1', 'A', { 1: { ref: 10, pred: 30, refMl: 1, predMl: 3 } })];
    expect(labelSummary(recs, 'A@1').labels[0]!.sizes).toEqual([{ caseId: 'c1', value: 3 }]);
  });

  it('a reference that differs between models is taken from the first record and counted', () => {
    const recs = [
      rec('c1', 'A', { 1: { ref: 10, refMl: 1 } }),
      rec('c1', 'B', { 1: { ref: 12, refMl: 1.2 } }),
      rec('c2', 'A', { 1: { ref: 20, refMl: 2 } }),
      rec('c2', 'B', { 1: { ref: 20, refMl: 2 } }),
    ];
    const s = labelSummary(recs, REFERENCE);
    expect(s.refConflicts).toBe(1);
    expect(s.labels[0]!.sizes).toEqual([
      { caseId: 'c1', value: 1 },
      { caseId: 'c2', value: 2 },
    ]);
  });

  it('merges labels by name when result sets number them differently', () => {
    // Set X calls 1 Liver and 2 Spleen; set Y the other way round.
    const lists: Record<string, Record<number, string>> = { X: { 1: 'Liver', 2: 'Spleen' }, Y: { 1: 'Spleen', 2: 'Liver' } };
    const namer: LabelNamer = (r, v) => lists[r.labelListId ?? '']?.[v];
    const recs = [
      rec('x1', 'A', { 1: ml(100), 2: ml(10) }, {}, { labelListId: 'X', datasetName: 'x.csv' }),
      rec('y1', 'A', { 1: ml(20), 2: ml(200) }, {}, { labelListId: 'Y', datasetName: 'y.csv' }),
      // A label no list names keeps its number.
      rec('y2', 'A', { 3: ml(5) }, {}, { labelListId: 'Y', datasetName: 'y.csv' }),
    ];
    const s = labelSummary(recs, REFERENCE, namer);
    expect(s.labels.map((l) => [l.name, l.sizes.map((v) => v.value)])).toEqual([
      ['Liver', [10, 20]],
      ['Spleen', [1, 2]],
      ['Label 3', [0.5]],
    ]);
    // Without names the values are the labels.
    expect(labelSummary(recs, REFERENCE).labels.map((l) => l.name)).toEqual(['Label 1', 'Label 2', 'Label 3']);
  });

  it('records with no segmentation give no cases and no labels', () => {
    const cls: BenchmarkRecord = { ...rec('c1', 'A', {}), task: 'classification', segmentation: undefined };
    expect(labelSummary([cls], REFERENCE)).toMatchObject({ cases: 0, labels: [] });
    expect(labelSources([cls])).toEqual([]);
  });

  it('is memoised on the records array, the source and the namer', () => {
    expect(labelSummary(FIVE, REFERENCE)).toBe(labelSummary(FIVE, REFERENCE));
    expect(labelSummary(FIVE, 'A@1')).not.toBe(labelSummary(FIVE, REFERENCE));
    expect(labelSummary([...FIVE], REFERENCE)).not.toBe(labelSummary(FIVE, REFERENCE));
    const namer: LabelNamer = () => undefined;
    expect(labelSummary(FIVE, REFERENCE, namer)).toBe(labelSummary(FIVE, REFERENCE, namer));
  });
});

describe('sortedQuantile', () => {
  it("gives the same numbers as the chart kit's quantile", () => {
    const values = Array.from({ length: 37 }, (_, i) => ((i * 7919) % 101) / 3);
    const sorted = [...values].sort((a, b) => a - b);
    for (const p of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) expect(sortedQuantile(sorted, p)).toBe(quantile(values, p));
    expect(sortedQuantile([], 0.5)).toBeNaN();
  });
});

describe('coOccurrence', () => {
  it('gives row-conditional shares with counts; the diagonal is the present count', () => {
    const co = coOccurrence(FIVE, REFERENCE);
    expect(co.labels).toEqual(['Label 1', 'Label 2', 'Label 3']);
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

  it('ranks ordered pairs, strongest first, leaving out labels in no case', () => {
    const pairs = rankedPairs(coOccurrence(FIVE, REFERENCE));
    // Label 3 is in no case: no pair has it at either end.
    expect(pairs.map((p) => [p.from, p.to, p.share])).toEqual([
      ['Label 2', 'Label 1', 1],
      ['Label 1', 'Label 2', 0.4],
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
