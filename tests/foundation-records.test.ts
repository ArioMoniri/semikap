/**
 * Foundation-model results as tamias.benchmark.v1 records, and paired comparison of two
 * runs on the same items (McNemar for correct/incorrect, bootstrap CI for the mean
 * difference).
 */
import { describe, expect, it } from 'vitest';
import { parseNdjson, serializeNdjson } from '../src/lib/benchmark/store';
import { recordCompleteness } from '../src/lib/benchmark/completeness';
import { caseReviewRows } from '../src/lib/benchmark/case-review';
import {
  comparePairedRuns,
  foundationMetricMaps,
  isFoundationRecord,
  toBenchmarkRecords,
  type FoundationRun,
} from '../src/lib/foundation/eval/records';

function run(name: string, version: string, values: number[], kind: FoundationRun['kind'] = 'knn'): FoundationRun {
  return {
    model: { name, version, sha256: `${name}-${version}`, runtime: 'ort', dtype: 'fp32', provider: 'wasm' },
    kind,
    metric: 'correct',
    higherIsBetter: true,
    datasetName: 'toy-set',
    items: values.map((v, i) => ({ itemId: `img-${i}`, imageName: `img-${i}.png`, value: v })),
    inferMs: 12,
  };
}

const a = [1, 1, 0, 1, 0, 1, 1, 0, 1, 1];
const b = [1, 0, 0, 1, 1, 0, 0, 0, 1, 0];

describe('benchmark records', () => {
  it('one tamias.benchmark.v1 record per item that survives the NDJSON store', () => {
    const recs = toBenchmarkRecords(run('Toy encoder A', '1.0.0', a), {
      profileId: 'default',
      appVersion: '0.15.0',
      createdAt: '2026-12-07T00:00:00.000Z',
    });
    expect(recs).toHaveLength(10);
    expect(recs[0]).toMatchObject({
      schema: 'tamias.benchmark.v1',
      task: 'embedding',
      datasetName: 'toy-set',
      model: { name: 'Toy encoder A', version: '1.0.0', sha256: 'Toy encoder A-1.0.0' },
      case: { caseId: 'img-0', imageName: 'img-0.png' },
      foundation: { kind: 'knn', metric: 'correct', value: 1, runtime: 'ort', dtype: 'fp32' },
    });
    expect(new Set(recs.map((r) => r.id)).size).toBe(10);
    const back = parseNdjson(serializeNdjson(recs));
    expect(back).toHaveLength(10);
    expect(back.every(isFoundationRecord)).toBe(true);
  });

  it('per-model, per-item metric maps for the paired comparison tools', () => {
    const ctx = { profileId: 'p', appVersion: 'x', createdAt: '2026-12-07T00:00:00.000Z' };
    const recs = [
      ...toBenchmarkRecords(run('A', '1', a), ctx),
      ...toBenchmarkRecords(run('A', '1-int8', b), ctx),
      ...toBenchmarkRecords(run('A', '1', [0.5, 0.2], 'retrieval'), ctx),
    ];
    const maps = foundationMetricMaps(recs, 'knn', 'correct');
    expect([...maps.keys()]).toEqual(['A@1', 'A@1-int8']);
    expect(maps.get('A@1-int8')!.get('img-4')).toBe(1);
  });

  it('explicit task per evaluation kind, so other benchmark views skip these records', () => {
    const ctx = { profileId: 'p', appVersion: 'x', createdAt: '2026-12-07T00:00:00.000Z' };
    const taskOf = (kind: FoundationRun['kind']) => toBenchmarkRecords(run('A', '1', [1], kind), ctx)[0]!.task;
    expect(taskOf('knn')).toBe('embedding');
    expect(taskOf('linear-probe')).toBe('embedding');
    expect(taskOf('retrieval')).toBe('embedding');
    expect(taskOf('closed-vqa')).toBe('vlm');
    expect(taskOf('open-vqa')).toBe('vlm');
    expect(taskOf('latent-prediction')).toBe('world-model');
  });

  it('per-item wall time when the run measured it, otherwise the run total split evenly', () => {
    const ctx = { profileId: 'p', appVersion: 'x', createdAt: '2026-12-07T00:00:00.000Z' };
    const r = run('V', '1', [1, 0], 'closed-vqa');
    r.items[0]!.ms = 900;
    r.items[1]!.ms = 300;
    const recs = toBenchmarkRecords(r, ctx);
    expect(recs.map((x) => x.runtime.inferMs)).toEqual([900, 300]);
    expect(toBenchmarkRecords(run('A', '1', [1, 0]), ctx).map((x) => x.runtime.inferMs)).toEqual([6, 6]);
  });

  it('records the pooling and hash kind when given', () => {
    const ctx = { profileId: 'p', appVersion: 'x', createdAt: '2026-12-07T00:00:00.000Z' };
    const r = run('D', '1', [1]);
    r.model.pooling = 'cls (model has no pooler output)';
    r.model.hashKind = 'fingerprint';
    expect(toBenchmarkRecords(r, ctx)[0]!.foundation).toMatchObject({
      pooling: 'cls (model has no pooler output)',
      hashKind: 'fingerprint',
    });
  });

  it('records written before the explicit tasks (task "classification" + block) still read', () => {
    const old = {
      schema: 'tamias.benchmark.v1',
      id: 'fm-old-0',
      profileId: 'p',
      datasetName: 'toy-set',
      task: 'classification',
      model: { name: 'A', version: '1', sha256: 'x' },
      case: { caseId: 'img-0', imageName: 'img-0.png' },
      runtime: { provider: 'wasm', inferMs: 1, totalMs: 1 },
      createdAt: '2026-12-01T00:00:00.000Z',
      appVersion: '0.15.0',
      foundation: { kind: 'knn', metric: 'correct', value: 1, higherIsBetter: true, runtime: 'ort' },
    };
    const back = parseNdjson(JSON.stringify(old));
    expect(back.every(isFoundationRecord)).toBe(true);
    expect(foundationMetricMaps(back, 'knn', 'correct').get('A@1')!.get('img-0')).toBe(1);
  });
});

describe('other benchmark views', () => {
  const ctx = { profileId: 'p', appVersion: 'x', createdAt: '2026-12-07T00:00:00.000Z' };
  const recs = toBenchmarkRecords(run('A', '1', [1, 0], 'closed-vqa'), ctx);
  it('completeness counts the foundation score as an AI result', () => {
    expect(recordCompleteness(recs[0]!).hasAiResult).toBe(true);
  });
  it('case review shows the foundation metric and value', () => {
    const rows = caseReviewRows(recs);
    expect(rows[1]).toMatchObject({ task: 'vlm', metric: 'correct', value: 0 });
    expect(rows[0]!.dice).toBeUndefined();
  });
});

describe('paired comparison', () => {
  it('McNemar on binary outcomes (exact when discordant pairs < 25)', () => {
    const c = comparePairedRuns(run('A', '1', a), run('B', '1', b));
    expect(c.n).toBe(10);
    expect(c.meanA).toBeCloseTo(0.7, 12);
    expect(c.meanB).toBeCloseTo(0.4, 12);
    expect(c.diff).toBeCloseTo(0.3, 12);
    expect(c.test).toBe('McNemar (exact)');
    expect(c.mcnemar?.chi2).toBeCloseTo(0.8, 12);
    expect(c.pValue).toBeCloseTo(0.375, 12);
    expect(c.ciLow).toBeLessThanOrEqual(c.diff);
    expect(c.ciHigh).toBeGreaterThanOrEqual(c.diff);
  });

  it('bootstrap on continuous per-item values, aligned by item id', () => {
    const x = run('A', '1', [0.9, 0.8, 0.7, 0.6, 0.5], 'retrieval');
    const y = run('B', '1', [0.5, 0.6, 0.7, 0.8], 'retrieval');
    const c = comparePairedRuns(x, y);
    expect(c.n).toBe(4);
    expect(c.test).toBe('paired bootstrap');
    expect(c.diff).toBeCloseTo(0.1, 12);
    expect(c.mcnemar).toBeUndefined();
  });

  it('refuses to compare runs with no shared items', () => {
    const x = run('A', '1', [1, 0]);
    const y = { ...run('B', '1', [1, 0]), items: [{ itemId: 'other', imageName: 'o.png', value: 1 }] };
    expect(() => comparePairedRuns(x, y)).toThrow(/share/);
  });
});
