import { describe, expect, it } from 'vitest';
import { buildReportFiles, bootstrapMedianCI, runtimeSummary } from '../src/lib/benchmark/report-tables';
import { pseudonym } from '../src/lib/benchmark/export-privacy';
import { mannWhitneyU, signedRankTest } from '../src/lib/stats/multi-model';
import { wilcoxonSignedRank } from '../src/lib/stats/paired-tests';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';

// Ported from the released line (v0.16.2, tests/report-tables.test.ts, commits dee6099 and
// 6690552). Made-up Dice values on a few records: the expected statistics are worked out in
// the comments. Changed on purpose: the report is built from pseudonymised records (dataset
// names appear as dataset-… pseudonyms), and whether a model was trained on a dataset is passed
// in (`trainedOn`) instead of read from the catalogue, which this slice does not bring.
// The records below carry the liver/tumour group marker (`labelGroups`), which the report now
// needs before it calls label 1 "whole_liver" (review of #196, H3).

const SALT = 'r'.repeat(64);
const ds = (name: string) => pseudonym(SALT, 'dataset', name);

function rec(model: string, dsName: string, caseId: string, dice: number): BenchmarkRecord {
  return {
    schema: 'tamias.benchmark.v1',
    id: `${model}${dsName}${caseId}`,
    profileId: 'p',
    datasetName: dsName,
    task: 'segmentation',
    model: { name: model, version: '1', sha256: model },
    case: { caseId, imageName: caseId },
    runtime: { provider: 'cpu', inferMs: 1000, totalMs: 1 },
    segmentation: [{ label: 1, dice, iou: dice, precision: 1, recall: 1, f1: dice, tp: 1, fp: 0, fn: 0, refVoxels: 1, predVoxels: 1, volumeDiffMl: 0, volumetricSimilarity: 1, hd95Mm: 1 - dice, assdMm: 0 }],
    labelGroups: 'liver-tumour',
    createdAt: '',
    appVersion: 'x',
  };
}

const NNUNET = 'nnU-Net v2 Liver+Lesion (BAMF, LiTS)';
/** Stands in for the catalogue: the nnU-Net liver model was trained on MSD Task03. */
const trainedOn = (modelKey: string, datasetId: string) => modelKey.startsWith(NNUNET) && datasetId === 'msd-task03-liver';

describe('buildReportFiles', () => {
  const recs = ['c1', 'c2', 'c3'].flatMap((c, i) => [rec('A', 'hcc', c, 0.9 + i / 100), rec('B', 'hcc', c, 0.8 + i / 100), rec('A', 'msd', c, 0.95), rec('B', 'msd', c, 0.9)]);
  it('emits the manuscript table set', async () => {
    const files = await buildReportFiles(recs, { salt: SALT });
    for (const f of ['per_case.csv', 'summary.csv', 'friedman.csv', 'REPORT.md', `pairwise_${await ds('hcc')}_whole_liver_dice.csv`, 'cross_dataset_whole_liver_dice.csv']) {
      expect(files[f], f).toBeDefined();
    }
    expect(files['per_case.csv']!.split('\n')[0]).toContain('dataset,case,model');
  });
  it('REPORT.md has the Friedman line and methods', async () => {
    const files = await buildReportFiles(recs, { salt: SALT });
    // A beats B on all 3 cases: ranks (1, 2) per case, χ² = 12/(3·2·3)·(3² + 6²) − 3·3·3 = 3.00.
    expect(files['REPORT.md']).toMatch(/2 models × 3 complete cases\. Friedman χ²\(1\) = 3\.00/);
    expect(files['REPORT.md']).toMatch(/## Methods/);
  });
  it('the cross-dataset table carries the Mann-Whitney p of the statistics module', async () => {
    const files = await buildReportFiles(recs, { salt: SALT });
    const [a, b] = [await ds('hcc'), await ds('msd')].sort();
    const row = files['cross_dataset_whole_liver_dice.csv']!.split('\n').find((l) => l.includes(',A@1,'))!;
    const hcc = [0.9, 0.91, 0.92];
    const msd = [0.95, 0.95, 0.95];
    const p = a === (await ds('hcc')) ? mannWhitneyU(hcc, msd).pValue : mannWhitneyU(msd, hcc).pValue;
    expect(row.startsWith(`${a},${b},A@1,3,3,`)).toBe(true);
    expect(Number(row.split(',')[8])).toBeCloseTo(p, 5);
  });
});

describe('report-tables verifier fixes', () => {
  it('n = 10 differences 1..10: approximate p 0.0059, exact p 2/2^10 (the report now uses the exact one)', () => {
    // Was a test of minWilcoxonP, removed in the review of #196 (H2): the report no longer claims a
    // tie-free "smallest attainable" p. The same two numbers are pinned here instead.
    // scipy.stats.wilcoxon(range(1, 11), correction=True, method='approx').pvalue = 0.005921537024148715
    const d = Array.from({ length: 10 }, (_, i) => i + 1);
    expect(wilcoxonSignedRank(d).pValue).toBeCloseTo(0.005921537024148715, 6);
    // scipy.stats.wilcoxon(range(1, 11), method='exact').pvalue = 0.001953125
    expect(signedRankTest(d)).toEqual({ pValue: 0.001953125, method: 'exact' });
  });
  it('bootstrap CI is deterministic and brackets the median', () => {
    const d = [0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.07];
    const [lo, hi] = bootstrapMedianCI(d);
    expect(bootstrapMedianCI(d)).toEqual([lo, hi]);
    expect(lo).toBeLessThanOrEqual(0.04);
    expect(hi).toBeGreaterThanOrEqual(0.04);
  });
  it('neutralises spreadsheet formulas in text cells', async () => {
    const files = await buildReportFiles([rec('=HYPERLINK("x")', 'hcc', 'c1', 0.9), rec('B', 'hcc', 'c1', 0.8)], { salt: SALT });
    expect(files['per_case.csv']).toContain(`"'=HYPERLINK(""x"")@1"`);
    expect(files['nemenyi_pairs.csv']).toBeDefined();
  });
});

describe('report provenance flags', () => {
  it('flags a model scored on its own training data with † and prints the notes given', async () => {
    const mk = (model: string, c: string, d: number) => ({ ...rec(model, 'msd-task03-liver', c, d) });
    const rs = ['a', 'b', 'c'].flatMap((c, i) => [
      mk(NNUNET, c, 0.95 + i / 100),
      mk('LightningMedSeg3D UNet (BTCV, 14-class)', c, 0.9 + i / 100),
    ]);
    const files = await buildReportFiles(rs, { salt: SALT, trainedOn, methodsNotes: ['MSD Task03 Liver: CC-BY-SA-4.0.'] });
    expect(files['REPORT.md']).toContain(`${NNUNET} †`);
    expect(files['REPORT.md']).not.toContain('UNet (BTCV, 14-class) †');
    expect(files['REPORT.md']).toContain('resubstitution');
    expect(files['REPORT.md']).toContain('### Datasets and models');
    expect(files['REPORT.md']).toContain('- MSD Task03 Liver: CC-BY-SA-4.0.');
    expect(files['summary.csv']).toContain(',true');
  });
  it('marks no model without trainedOn', async () => {
    const rs = ['a', 'b', 'c'].flatMap((c, i) => [rec(NNUNET, 'msd-task03-liver', c, 0.95 + i / 100), rec('U', 'msd-task03-liver', c, 0.9)]);
    const files = await buildReportFiles(rs, { salt: SALT });
    expect(files['REPORT.md']).not.toContain('†');
    expect(files['REPORT.md']).not.toContain('### Datasets and models');
  });
});

describe('report runtime + external-only analysis', () => {
  it('Methods names the runtime recorded in the records, not a hard-coded one', async () => {
    const r = { ...rec('A', 'hcc', 'c1', 0.9), runtime: { provider: 'cpu (onnxruntime-node)', inferMs: 1, totalMs: 1 }, env: { provider: 'cpu', appVersion: 'headless-runner', runner: 'headless' as const, wasmThreads: 4, cpuCores: 4, ortVersion: 'onnxruntime-node 1.22.0' } };
    expect(runtimeSummary([r])).toBe('headless runner, cpu (onnxruntime-node 1.22.0), 4 threads, 4 cores [1 record]');
    expect((await buildReportFiles([r, rec('B', 'hcc', 'c1', 0.8)], { salt: SALT }))['REPORT.md']).toContain('headless runner, cpu (onnxruntime-node 1.22.0)');
  });
  it('repeats Friedman on external models when a † model is in the pool', async () => {
    const rs = ['a', 'b', 'c', 'd'].flatMap((c, i) => [
      rec(NNUNET, 'msd-task03-liver', c, 0.97),
      rec('LightningMedSeg3D UNet (BTCV, 14-class)', 'msd-task03-liver', c, 0.9 + i / 100),
      rec('LightningMedSeg3D VNet (BTCV, 14-class)', 'msd-task03-liver', c, 0.85 + i / 100),
    ]);
    const f = await buildReportFiles(rs, { salt: SALT, trainedOn });
    expect(f['REPORT.md']).toContain('External models only (excluding †; 2 models × 4 complete cases)');
    expect(f['friedman.csv']).toContain('dice (external only)');
  });
  it('external-only analysis uses every case the external models share, not just the † model’s cases', async () => {
    const cases = ['a', 'b', 'c', 'd', 'e', 'f'];
    const rs = cases.flatMap((c, i) => [
      ...(i < 3 ? [rec(NNUNET, 'msd-task03-liver', c, 0.97)] : []),
      rec('LightningMedSeg3D UNet (BTCV, 14-class)', 'msd-task03-liver', c, 0.9 + i / 100),
      rec('LightningMedSeg3D VNet (BTCV, 14-class)', 'msd-task03-liver', c, 0.85 + i / 100),
    ]);
    const msd = await ds('msd-task03-liver');
    const row = (await buildReportFiles(rs, { salt: SALT, trainedOn }))['friedman.csv']!
      .split('\n')
      .find((l) => l.startsWith(`${msd},whole_liver,dice (external only)`))!;
    // k_models, n_cases follow the metric column.
    expect(row.split(',').slice(3, 5)).toEqual(['2', '6']);
  });
});

describe('cross-dataset tables', () => {
  it('compare every pair of raw datasets, never a dataset with its own post-processed variant', async () => {
    const rs = ['c1', 'c2', 'c3'].flatMap((c, i) =>
      ['crlm', 'hcc', 'msd'].flatMap((d) => [rec('A', d, c, 0.9 + i / 100), rec('B', d, c, 0.8 + i / 100)])
    );
    const lcc = rs.filter((r) => r.datasetName === 'crlm').map((r) => ({ ...r, id: `${r.id}-lcc`, postprocess: ['lcc' as const] }));
    const csvText = (await buildReportFiles([...rs, ...lcc], { salt: SALT }))['cross_dataset_whole_liver_dice.csv']!;
    const [head, ...rows] = csvText.trim().split('\n');
    expect(head!.split(',').slice(0, 3)).toEqual(['dataset_a', 'dataset_b', 'model']);
    const pairs = [...new Set(rows.map((l) => l.split(',').slice(0, 2).join(' vs ')))];
    const names = (await Promise.all(['crlm', 'hcc', 'msd'].map(ds))).sort();
    expect(pairs).toEqual([`${names[0]} vs ${names[1]}`, `${names[0]} vs ${names[2]}`, `${names[1]} vs ${names[2]}`]);
  });
});
