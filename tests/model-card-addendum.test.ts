import { describe, expect, it } from 'vitest';
import { modelCardAddendum, recordsOfModel } from '../src/lib/registry/model-card-addendum';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';
import type { SegMetrics } from '../src/lib/metrics/segmentation';

const model = { name: 'LiverNet', version: '2', sha256: 'aaa' };

function seg(dice: number): SegMetrics {
  return {
    label: 1, dice, iou: dice, precision: 1, recall: 1, f1: dice, tp: 1, fp: 0, fn: 0, refVoxels: 1, predVoxels: 1,
    volumeDiffMl: 1, volumetricSimilarity: 1, hd95Mm: 4, assdMm: 1,
  };
}

function rec(id: string, dice: number, extra: Partial<BenchmarkRecord> = {}): BenchmarkRecord {
  return {
    schema: 'tamias.benchmark.v1',
    id,
    profileId: 'p',
    datasetName: 'liver',
    task: 'segmentation',
    model,
    case: { caseId: id, imageName: `${id}.nii`, meta: { modality: 'CT', manufacturer: id === 'c' ? 'GE' : 'Siemens' } },
    runtime: { provider: 'wasm', inferMs: 10, totalMs: 20 },
    segmentation: [seg(dice)],
    createdAt: '',
    appVersion: '',
    ...extra,
  };
}

const records = [
  rec('a', 0.9),
  rec('b', 0.8),
  rec('c', 0.5),
  rec('other', 0.1, { model: { name: 'Other', version: '1', sha256: 'bbb' } }),
];

describe('modelCardAddendum', () => {
  it('uses only this model\'s records', () => {
    expect(recordsOfModel(records, model).map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('reports segmentation means, the lowest cases and subgroups', () => {
    const md = modelCardAddendum({ model, records, generatedAt: '2026-12-07' });
    expect(md).toContain('# Local results addendum: LiverNet 2');
    expect(md).toContain('- **Scored runs:** 3');
    expect(md).toContain('| Dice | 0.733 | 0.800 |');
    expect(md).toContain('Lowest Dice: c (0.500), b (0.800), a (0.900).');
    expect(md).toContain('| Manufacturer: GE | 1 | 0.500 |');
    expect(md).toContain('| Manufacturer: Siemens | 2 | 0.850 |');
    expect(md).toContain('| Modality: CT | 3 | 0.733 |');
    expect(md).toContain('- Runtime (no logged runs of this model).');
    expect(md).not.toContain('0.100');
  });

  it('adds runtime for this model only, and says when nothing was scored', () => {
    const row = (m: string) => ({
      model: m, environment: 'Chrome 131, Linux, wasm', runs: 2, failures: 1, failureRate: 0.5,
      median: { readMs: NaN, preprocessMs: NaN, loadMs: 50, inferMs: 400, postprocessMs: NaN, renderMs: NaN, totalMs: 500 },
      p95: { readMs: NaN, preprocessMs: NaN, loadMs: 50, inferMs: 400, postprocessMs: NaN, renderMs: NaN, totalMs: 700 },
      peakHeapMb: NaN, errors: ['out of memory'],
    });
    const md = modelCardAddendum({ model, records: [], runtime: [row('LiverNet 2'), row('Other 1')], generatedAt: '' });
    expect(md).toContain('| Chrome 131, Linux, wasm | 2 | 1 (50%) | 50 | 400 | 500 | 700 |');
    expect(md.match(/Chrome 131/g)).toHaveLength(1);
    expect(md).toContain('Failures: out of memory.');
    expect(md).toContain('- Accuracy (no scored segmentation or classification runs).');
  });
});
