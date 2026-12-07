import { describe, expect, it } from 'vitest';
import { subgroupByModel } from '../src/lib/benchmark/subgroup';
import { summarizeCompleteness } from '../src/lib/benchmark/completeness';
import { fieldLabel, FIELD_LABELS } from '../src/lib/benchmark/field-labels';
import { summarizeByTask } from '../src/lib/benchmark/task-summary';
import { classificationRunRecord } from '../src/lib/eval/compare-records';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';
import type { SegMetrics } from '../src/lib/metrics/segmentation';
import type { CaseMeta } from '../src/lib/datasets/manifest';

function seg(dice: number, label = 1): SegMetrics {
  return {
    label,
    dice,
    iou: dice / (2 - dice),
    precision: 0,
    recall: 0,
    f1: 0,
    tp: 0,
    fp: 0,
    fn: 0,
    refVoxels: 0,
    predVoxels: 0,
    volumeDiffMl: 0,
    volumetricSimilarity: 0,
    hd95Mm: 2,
    assdMm: 1,
  };
}

function rec(model: string, caseId: string, meta: CaseMeta, s: SegMetrics[], id = `${model}-${caseId}`): BenchmarkRecord {
  return {
    schema: 'tamias.benchmark.v1',
    id,
    profileId: 'p',
    datasetName: 'ds',
    task: 'segmentation',
    model: { name: model, version: '1', sha256: '' },
    case: { caseId, imageName: `${caseId}.nii`, meta },
    runtime: { provider: 'wasm', inferMs: 10, totalMs: 10 },
    segmentation: s,
    createdAt: '2026-01-01T00:00:00Z',
    appVersion: 't',
  };
}

const CT = { modality: 'CT' };
const MR = { modality: 'MR' };
const records: BenchmarkRecord[] = [
  rec('A', 'ct1', CT, [seg(0.8, 1), seg(0.6, 2)]),
  rec('A', 'ct2', CT, [seg(0.8)]),
  rec('A', 'ct3', CT, [seg(0.9)]),
  rec('A', 'mr1', MR, [seg(0.5)]),
  rec('A', 'mr2', MR, [seg(0.6)]),
  rec('B', 'ct1', CT, [seg(0.6)]),
  rec('B', 'ct2', CT, [seg(0.65)]),
  rec('B', 'ct3', CT, [seg(0.1)], 'B-ct3-old'),
  rec('B', 'ct3', CT, [seg(0.85)]), // a re-run supersedes the earlier record for the same case
  rec('B', 'mr1', MR, [seg(0.4)]),
];

describe('subgroupByModel: one table per model, n distinct cases and a CI per cell', () => {
  // References: scipy.stats.t.ppf(0.975, n − 1); mean ± t·s/√n, clipped to [0, 1] for Dice.
  const out = subgroupByModel(records, 'modality', 'dice');

  it('never pools models', () => {
    expect(out.map((g) => g.model)).toEqual(['A@1', 'B@1']);
    expect(out[0]!.rows.map((r) => r.key)).toEqual(['CT', 'MR']);
  });

  it('A / CT: n 3, mean 0.8, 95% CI 0.55159 to 1 (upper clipped from 1.04841)', () => {
    const r = out[0]!.rows[0]!;
    expect(r.n).toBe(3);
    expect(r.mean).toBeCloseTo(0.8, 12);
    expect(r.ciLow).toBeCloseTo(0.5515862288249669, 9);
    expect(r.ciHigh).toBe(1);
    expect(r.ciMethod).toMatch(/t interval/);
  });

  it('A / MR: n 2, mean 0.55, CI clipped to 0 to 1', () => {
    const r = out[0]!.rows[1]!;
    expect(r.n).toBe(2);
    expect(r.mean).toBeCloseTo(0.55, 12);
    expect(r.ciLow).toBe(0);
    expect(r.ciHigh).toBe(1);
  });

  it('B / CT uses the latest record for ct3: n 3, mean 0.7, CI 0.37138 to 1', () => {
    const r = out[1]!.rows[0]!;
    expect(r.n).toBe(3);
    expect(r.mean).toBeCloseTo(0.7, 12);
    expect(r.ciLow).toBeCloseTo(0.3713794696135787, 9);
    expect(r.ciHigh).toBe(1);
  });

  it('B / MR: one case has no CI', () => {
    const r = out[1]!.rows[1]!;
    expect(r.n).toBe(1);
    expect(r.mean).toBeCloseTo(0.4, 12);
    expect(Number.isNaN(r.ciLow)).toBe(true);
    expect(Number.isNaN(r.ciHigh)).toBe(true);
  });

  it('HD95 is not clipped to [0, 1]', () => {
    const hd = subgroupByModel(records, 'modality', 'hd95Mm');
    expect(hd[0]!.rows[0]!.mean).toBe(2);
    expect(hd[0]!.rows[0]!.ciHigh).toBe(2);
  });
});

describe('completeness counts distinct cases, not records', () => {
  it('10 records over 5 cases and 2 models → 5 cases', () => {
    const s = summarizeCompleteness(records).summary;
    expect(s.total).toBe(5);
    expect(s.cases).toBe(5);
    expect(s.records).toBe(10);
    expect(s.models).toBe(2);
  });
});

describe('human labels for raw field names', () => {
  it('maps the fields the analysis shows', () => {
    expect(fieldLabel('bodyPart')).toBe('Body part');
    expect(fieldLabel('ageBand')).toBe('Age band');
    expect(fieldLabel('hd95Mm')).toBe('HD95 (mm)');
    expect(fieldLabel('inferMs')).toBe('Inference time (ms)');
    expect(fieldLabel('caseId')).toBe('Case');
    expect(fieldLabel('somethingNew')).toBe('Something new');
    for (const [k, v] of Object.entries(FIELD_LABELS)) {
      expect(v.length).toBeGreaterThan(1);
      expect(v).not.toBe(k);
    }
  });
});

describe('summarizeByTask: consistent counts per task', () => {
  const cls = (name: string) =>
    classificationRunRecord({
      profileId: 'p',
      appVersion: 't',
      modelName: name,
      datasetName: 'cxr.csv',
      cases: [
        { caseId: 'x1', label: 1, score: 0.9 },
        { caseId: 'x2', label: 0, score: 0.2 },
      ],
      id: name,
      createdAt: '2026-01-01T00:00:00Z',
    });

  it('two classification runs and no segmentation', () => {
    const s = summarizeByTask([cls('A'), cls('B')]);
    expect(s.classification).toMatchObject({ runs: 2, models: 2, cases: 2 });
    expect(s.segmentation).toMatchObject({ runs: 0, models: 0, cases: 0 });
    expect(s.total).toBe(2);
    expect(s.sentence).toBe('2 classification runs (2 models, 2 cases); no segmentation runs yet.');
  });

  it('segmentation only', () => {
    const s = summarizeByTask(records);
    expect(s.segmentation).toMatchObject({ runs: 10, models: 2, cases: 5 });
    expect(s.sentence).toBe('10 segmentation runs (2 models, 5 cases); no classification runs yet.');
  });

  it('both, and none', () => {
    expect(summarizeByTask([...records, cls('A')]).sentence).toBe(
      '10 segmentation runs (2 models, 5 cases); 1 classification run (1 model, 2 cases).',
    );
    expect(summarizeByTask([]).sentence).toBe('No runs yet.');
  });
});
