import { describe, expect, it } from 'vitest';
import { recordsToMatrix, crossDatasetSummary, canonicalDatasetId, crossDatasetPairs, datasetKey } from '../src/lib/benchmark/compare';
import { metricMapsByModel } from '../src/lib/eval/compare-records';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';

// Ported from the released line (v0.16.2, tests/compare-matrix.test.ts), matrix and
// cross-dataset parts. Made-up scores on a few records: the expected values are counted by hand.
// Changed on purpose: a value that is not a number is missing (the current app's rule), not
// scored as the worst value; the NDJSON import tests stay with the import (not ported here).

function rec(model: string, ds: string, caseId: string, dice: number, label = 1): BenchmarkRecord {
  return {
    schema: 'tamias.benchmark.v1',
    id: `${model}-${ds}-${caseId}-${label}`,
    profileId: 'default',
    datasetName: ds,
    task: 'segmentation',
    model: { name: model, version: '1', sha256: model.padEnd(64, '0') },
    case: { caseId, imageName: `${caseId}.nii.gz` },
    runtime: { provider: 'cpu', inferMs: 1, totalMs: 1 },
    segmentation: [
      { label, dice, iou: dice, precision: 1, recall: 1, f1: dice, tp: 1, fp: 0, fn: 0, refVoxels: 1, predVoxels: 1, volumeDiffMl: 0, volumetricSimilarity: 1, hd95Mm: 1 - dice, assdMm: 0 },
    ],
    createdAt: '2026-01-01T00:00:00Z',
    appVersion: 'x',
  };
}

const recs = [
  rec('A', 'hcc', 'c1', 0.9), rec('B', 'hcc', 'c1', 0.8),
  rec('A', 'hcc', 'c2', 0.95), rec('B', 'hcc', 'c2', 0.85),
  rec('A', 'hcc', 'c3', 0.7), // B missing c3 → dropped (complete cases only)
  rec('A', 'msd', 'm1', 0.97), rec('B', 'msd', 'm1', 0.96),
];

describe('recordsToMatrix', () => {
  it('builds a complete-case cases × models matrix for one dataset/label/metric', () => {
    const m = recordsToMatrix(recs, { dataset: 'hcc', label: 1, metric: 'dice' });
    expect(m.models).toEqual(['A@1', 'B@1']);
    expect(m.cases).toEqual(['c1', 'c2']);
    expect(m.values).toEqual([[0.9, 0.8], [0.95, 0.85]]);
    expect(m.droppedCases).toEqual(['c3']);
    expect(m.missing).toEqual([0, 0]);
  });
  it('lower-is-better metrics are flagged', () => {
    expect(recordsToMatrix(recs, { dataset: 'hcc', label: 1, metric: 'hd95Mm' }).higherIsBetter).toBe(false);
  });
  it('lists datasets when none is given', () => {
    expect(recordsToMatrix(recs, { label: 1, metric: 'dice' }).datasets).toEqual(['hcc', 'msd']);
  });
  it('uses the model key of the paired comparison', () => {
    const m = recordsToMatrix(recs, { dataset: 'hcc', label: 1, metric: 'dice' });
    expect(m.models).toEqual([...metricMapsByModel(recs, 'dice').keys()].sort());
  });
});

describe('crossDatasetSummary', () => {
  it('matches records by canonical dataset id and never pools a post-processed variant with its raw dataset', () => {
    const r = [
      rec('A', 'hcc_tace_seg', 'c1', 0.9),
      rec('A', 'hcc-tace-seg', 'c2', 0.8),
      { ...rec('A', 'hcc-tace-seg', 'c1', 0.1), id: 'lcc', postprocess: ['lcc'] },
      rec('B', 'msd', 'm1', 0.5),
    ];
    const s = crossDatasetSummary(r, { label: 1, metric: 'dice', datasets: ['hcc-tace-seg', 'hcc-tace-seg [lcc]'] });
    expect(s.map((x) => [x.model, x.n])).toEqual([
      ['A@1', [2, 1]],
      ['B@1', [0, 0]],
    ]);
    expect(s[0]!.median[0]).toBeCloseTo(0.85, 12);
    expect(s[0]!.median[1]).toBeCloseTo(0.1, 12);
  });
  it('per model: median per dataset and Mann-Whitney between two datasets', () => {
    const s = crossDatasetSummary(recs, { label: 1, metric: 'dice', datasets: ['hcc', 'msd'] });
    const a = s.find((r) => r.model === 'A@1')!;
    expect(a.n).toEqual([3, 1]);
    expect(a.median[0]).toBeCloseTo(0.9, 9);
    expect(a.median[1]).toBeCloseTo(0.97, 9);
    expect(a.pValue).toBeGreaterThan(0);
  });
});

describe('recordsToMatrix keying', () => {
  it('does not merge the same caseId from two datasets when no dataset filter is given', () => {
    const r = [rec('A', 'hcc', 'c1', 0.9), rec('B', 'hcc', 'c1', 0.8), rec('A', 'msd', 'c1', 0.1), rec('B', 'msd', 'c1', 0.4)];
    const m = recordsToMatrix(r, { label: 1, metric: 'dice' });
    expect(m.cases).toEqual(['hcc/c1', 'msd/c1']);
    expect(m.values).toEqual([[0.9, 0.8], [0.1, 0.4]]);
  });
});

describe('dataset id normalisation (runner folder names ↔ catalogue ids)', () => {
  it('maps hcc_tace_seg / msd_task03_liver to catalogue ids and merges them in matrices', () => {
    expect(canonicalDatasetId('hcc_tace_seg')).toBe('hcc-tace-seg');
    expect(canonicalDatasetId('msd_task03_liver')).toBe('msd-task03-liver');
    expect(canonicalDatasetId('custom set')).toBe('custom set');
    const r = [rec('A', 'hcc_tace_seg', 'c1', 0.9), rec('B', 'hcc-tace-seg', 'c1', 0.8)];
    const m = recordsToMatrix(r, { dataset: 'hcc-tace-seg', label: 1, metric: 'dice' });
    expect(m.datasets).toEqual(['hcc-tace-seg']);
    expect(m.values).toEqual([[0.9, 0.8]]);
  });
  it('writes only known post-processing step names into the key', () => {
    expect(datasetKey({ datasetName: 'hcc', postprocess: ['fov', 'lcc'] })).toBe('hcc [fov+lcc]');
    expect(datasetKey({ datasetName: 'hcc', postprocess: ['Jane Doe 1980'] })).toBe('hcc [other]');
    expect(datasetKey({ datasetName: 'hcc', postprocess: [] })).toBe('hcc');
  });
});

describe('missing values and re-runs follow the current app', () => {
  const withHd = (r: BenchmarkRecord, dice: number, hd: number): BenchmarkRecord => ({
    ...r,
    segmentation: [{ ...r.segmentation![0]!, dice, hd95Mm: hd }],
  });
  it('a surface metric undefined by an empty prediction is missing: the case leaves the matrix for every model and is counted', () => {
    const rs = [
      withHd(rec('A', 'hcc', 'c1', 0.9), 0.9, 5),
      withHd(rec('B', 'hcc', 'c1', 0.8), 0.8, 9),
      withHd(rec('A', 'hcc', 'c2', 0.9), 0.9, 4),
      withHd(rec('B', 'hcc', 'c2', 0), 0, NaN), // B predicted nothing
    ];
    const m = recordsToMatrix(rs, { dataset: 'hcc', label: 1, metric: 'hd95Mm' });
    expect(m.cases).toEqual(['c1']);
    expect(m.values).toEqual([[5, 9]]);
    expect(m.droppedCases).toEqual(['c2']);
    expect(m.missing).toEqual([0, 1]);
    // Dice is defined for that case, so it stays in the Dice matrix.
    expect(recordsToMatrix(rs, { dataset: 'hcc', label: 1, metric: 'dice' }).cases).toEqual(['c1', 'c2']);
  });
  it('the paired comparison treats the same case the same way (NaN, left out)', () => {
    const rs = [withHd(rec('A', 'hcc', 'c2', 0.9), 0.9, 4), withHd(rec('B', 'hcc', 'c2', 0), 0, NaN)];
    expect(metricMapsByModel(rs, 'hd95').get('B@1')).toBeUndefined();
    expect(recordsToMatrix(rs, { dataset: 'hcc', label: 1, metric: 'hd95Mm' }).cases).toEqual([]);
  });
  it('a later record for the same model and case replaces the earlier one', () => {
    const rerun = { ...rec('A', 'hcc', 'c1', 0.5), id: 'rerun' };
    const m = recordsToMatrix([...recs, rerun], { dataset: 'hcc', label: 1, metric: 'dice' });
    expect(m.values[0]).toEqual([0.5, 0.8]);
    const s = crossDatasetSummary([...recs, rerun], { label: 1, metric: 'dice', datasets: ['hcc', 'msd'] });
    const a = s.find((r) => r.model === 'A@1')!;
    expect(a.n).toEqual([3, 1]);
    expect(a.median[0]).toBeCloseTo(0.7, 9); // {0.5, 0.95, 0.7}
    // Same rule as the paired comparison.
    expect(metricMapsByModel([...recs, rerun], 'dice').get('A@1')!.get('c1')).toBe(0.5);
  });
});

describe('crossDatasetPairs', () => {
  it('pairs datasets with different base ids and the same post-processing; never a dataset with its own variant', () => {
    expect(crossDatasetPairs(['crlm', 'crlm [lcc]', 'hcc-tace-seg', 'hcc-tace-seg [fov]', 'msd-task03-liver'])).toEqual([
      ['crlm', 'hcc-tace-seg'],
      ['crlm', 'msd-task03-liver'],
      ['hcc-tace-seg', 'msd-task03-liver'],
    ]);
    expect(crossDatasetPairs(['a [lcc]', 'b [lcc]', 'b'])).toEqual([['a [lcc]', 'b [lcc]']]);
  });
  // Changed from v0.16.2, which fell back to the first two keys (a dataset and its own
  // post-processed variant): that ran Mann-Whitney on the same cases as if they were
  // independent groups. There is no fallback now.
  it('gives no pair when no two datasets differ in base id at the same post-processing', () => {
    expect(crossDatasetPairs(['crlm', 'crlm [lcc]'])).toEqual([]);
    expect(crossDatasetPairs(['A', 'A [lcc]', 'B [fov]'])).toEqual([]);
    expect(crossDatasetPairs(['crlm'])).toEqual([]);
  });
});
