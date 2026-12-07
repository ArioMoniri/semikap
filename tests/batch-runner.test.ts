import { describe, expect, it, vi } from 'vitest';
import {
  runBatch,
  collectRecords,
  summarizeBatch,
  batchDiceByModel,
  type BatchCaseOutcome,
} from '../src/lib/benchmark/batch-runner';
import type { BatchCase } from '../src/lib/benchmark/batch';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';

const CASES: BatchCase[] = [
  { caseId: 'c1', imageName: 'c1.nii.gz', referenceName: 'c1_seg.nii.gz' },
  { caseId: 'c2', imageName: 'c2.nii.gz' },
  { caseId: 'c3', imageName: 'c3.nii.gz', referenceName: 'c3_seg.nii.gz' },
];

function fakeRecord(caseId: string, model: string): BenchmarkRecord {
  return {
    schema: 'tamias.benchmark.v1',
    id: `${model}:${caseId}`,
    profileId: 'p',
    datasetName: 'batch',
    task: 'segmentation',
    model: { name: model, version: 'v', sha256: '' },
    case: { caseId, imageName: `${caseId}.nii.gz` },
    runtime: { provider: 'wasm', inferMs: 1, totalMs: 1 },
    segmentation: [],
    createdAt: '1970-01-01T00:00:00.000Z',
    appVersion: '1',
  };
}

describe('runBatch', () => {
  it('processes cases sequentially and in order', async () => {
    const seen: string[] = [];
    let concurrent = 0;
    let maxConcurrent = 0;
    const runOne = async (c: BatchCase) => {
      concurrent++;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      await Promise.resolve();
      seen.push(c.caseId);
      concurrent--;
      return { records: [], scored: false };
    };
    await runBatch(CASES, runOne);
    expect(seen).toEqual(['c1', 'c2', 'c3']);
    expect(maxConcurrent).toBe(1); // strictly one at a time
  });

  it('collects records and diff summaries per case', async () => {
    const runOne = async (c: BatchCase) => ({
      records: [fakeRecord(c.caseId, 'A'), fakeRecord(c.caseId, 'B')],
      diff: { both: 10, aOnly: 2, bOnly: 3, agreeFraction: 10 / 15 },
      scored: c.referenceName !== undefined,
    });
    const outcomes = await runBatch(CASES, runOne);
    expect(outcomes).toHaveLength(3);
    expect(outcomes[0]!.records).toHaveLength(2);
    expect(outcomes[0]!.diff?.both).toBe(10);
    expect(collectRecords(outcomes)).toHaveLength(6);
    const s = summarizeBatch(outcomes);
    expect(s).toEqual({ total: 3, ok: 3, failed: 0, scored: 2 });
  });

  it('isolates a failing case and keeps going', async () => {
    const runOne = async (c: BatchCase) => {
      if (c.caseId === 'c2') throw new Error('decode failed');
      return { records: [fakeRecord(c.caseId, 'A')], scored: false };
    };
    const outcomes = await runBatch(CASES, runOne);
    expect(outcomes).toHaveLength(3);
    expect(outcomes[1]!.error).toBe('decode failed');
    expect(outcomes[1]!.records).toEqual([]);
    expect(outcomes[0]!.error).toBeUndefined();
    expect(summarizeBatch(outcomes)).toEqual({ total: 3, ok: 2, failed: 1, scored: 0 });
  });

  it('reports start/done/error progress for each case', async () => {
    const events: string[] = [];
    const runOne = async (c: BatchCase) => {
      if (c.caseId === 'c3') throw new Error('boom');
      return { records: [], scored: false };
    };
    await runBatch(CASES, runOne, {
      onProgress: (p) => events.push(`${p.caseId}:${p.phase}`),
    });
    expect(events).toEqual([
      'c1:start', 'c1:done',
      'c2:start', 'c2:done',
      'c3:start', 'c3:error',
    ]);
  });

  it('stops before the next case when shouldCancel returns true', async () => {
    const runOne = vi.fn(async () => ({ records: [], scored: false }));
    let done = 0;
    const outcomes: BatchCaseOutcome[] = await runBatch(CASES, async (c, i) => {
      done = i;
      return runOne(c, i);
    }, { shouldCancel: () => done >= 1 });
    // c1 (i=0) runs; before c3 (i=2) shouldCancel sees done>=1 → stop after c2.
    expect(outcomes.length).toBeLessThanOrEqual(2);
    expect(outcomes.map((o) => o.caseId)).not.toContain('c3');
  });
});

describe('batchDiceByModel', () => {
  function scored(caseId: string, model: string, dice: number[]): BenchmarkRecord {
    const r = fakeRecord(caseId, model);
    r.segmentation = dice.map((d, i) => ({ label: i + 1, dice: d } as NonNullable<BenchmarkRecord['segmentation']>[number]));
    return r;
  }
  const outcomes: BatchCaseOutcome[] = [
    { caseId: 'c1', imageName: 'c1', scored: true, records: [scored('c1', 'A', [0.8, 0.6]), scored('c1', 'B', [0.5])] },
    { caseId: 'c2', imageName: 'c2', scored: false, records: [] },
    { caseId: 'c3', imageName: 'c3', scored: true, records: [scored('c3', 'A', [0.9]), scored('c3', 'B', [0.7])] },
    { caseId: 'c4', imageName: 'c4', scored: true, records: [scored('c4', 'A', [0.5]), scored('c4', 'B', [0.6])] },
  ];

  it('gives each model its mean Dice over the scored cases with a 95% t interval', () => {
    const s = batchDiceByModel(outcomes);
    expect(s.models.map((m) => m.model)).toEqual(['A v', 'B v']);
    const a = s.models[0]!;
    expect(a.n).toBe(3);
    // Per-case Dice is the mean over labels: 0.7, 0.9, 0.5.
    expect(a.mean).toBeCloseTo(0.7, 12);
    // sd 0.2, t(0.975, 2) = 4.302652729911275, half-width 4.3027 · 0.2 / √3.
    const half = (4.302652729911275 * 0.2) / Math.sqrt(3);
    expect(a.ciLow).toBeCloseTo(0.7 - half, 9);
    expect(a.ciHigh).toBeCloseTo(0.7 + half, 9);
  });

  it('keeps per-case Dice for each model, and no CI from a single case', () => {
    const s = batchDiceByModel(outcomes.slice(0, 1));
    expect(s.perCase.get('c1')).toEqual({ 'A v': 0.7, 'B v': 0.5 });
    expect(s.models[0]!.n).toBe(1);
    expect(Number.isNaN(s.models[0]!.ciLow)).toBe(true);
  });

  it('is empty when nothing was scored', () => {
    expect(batchDiceByModel([{ caseId: 'c', imageName: 'c', scored: false, records: [] }]).models).toEqual([]);
  });
});
