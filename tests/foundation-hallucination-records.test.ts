/**
 * CHAIR and POPE results as tamias.benchmark.v1 records, and their use in the paired
 * leaderboard (src/lib/eval/compare-records.ts + src/lib/stats/paired-t.ts).
 */
import { describe, expect, it } from 'vitest';
import { computeChair } from '../src/lib/foundation/eval/chair';
import { scorePope, type PopeQuestion } from '../src/lib/foundation/eval/pope';
import { COCO_VOCABULARY, objectMatcher } from '../src/lib/foundation/eval/vocabulary';
import { chairRuns, popeRun } from '../src/lib/foundation/eval/benchmark';
import { isFoundationRecord, toBenchmarkRecords, type FoundationModelRef } from '../src/lib/foundation/eval/records';
import {
  compareMetricsFor,
  defaultCompareMetric,
  describePairs,
  metricMapsByModel,
  pairedMetricValues,
} from '../src/lib/eval/compare-records';
import { pairedLeaderboard, pairedTTest } from '../src/lib/stats/paired-t';

const matcher = objectMatcher(COCO_VOCABULARY);
const gt: Record<string, string[]> = {
  'a.png': ['dog', 'couch'],
  'b.png': ['person', 'bicycle'],
  'c.png': ['car'],
  'd.png': ['cat', 'bed'],
};
const captions: Record<string, Record<string, string>> = {
  A: {
    'a.png': 'A dog and a cat on a sofa.', // 1 of 3 hallucinated
    'b.png': 'A man rides a bike.', // 0 of 2
    'c.png': 'A red car next to a bus.', // 1 of 2
    'd.png': 'A cat sleeps on a bed.', // 0 of 2
  },
  B: {
    'a.png': 'A dog on a couch with a cat and a bird.', // 2 of 4
    'b.png': 'A man rides a bike past a car.', // 1 of 3
    'c.png': 'A car.', // 0 of 1
    'd.png': 'A cat, a dog and a bird on a bed.', // 2 of 4
  },
};

function model(name: string): FoundationModelRef {
  return { name, version: 'q8', sha256: `${name}`.padEnd(64, '0'), runtime: 'transformers.js', provider: 'wasm' };
}

function recordsFor(name: string) {
  const r = computeChair(
    Object.keys(gt).map((id) => ({ itemId: id, caption: captions[name]![id]!, groundTruth: gt[id]! })),
    matcher,
  );
  return chairRuns(r, { model: model(name), datasetName: 'toy', inferMs: 400, source: 'caption' }).flatMap((run) =>
    toBenchmarkRecords(run, { profileId: 'p', appVersion: 'test', createdAt: '2026-12-07T00:00:00.000Z' }),
  );
}

describe('CHAIR runs as benchmark records', () => {
  it('stores per-image CHAIRi and CHAIRs, lower is better, as vlm records', () => {
    const recs = recordsFor('A');
    expect(recs.every(isFoundationRecord)).toBe(true);
    expect(recs.every((r) => r.task === 'vlm' && r.foundation.kind === 'chair' && !r.foundation.higherIsBetter)).toBe(true);
    const chairI = recs.filter((r) => r.foundation.metric === 'CHAIRi');
    expect(chairI.map((r) => [r.case.caseId, r.foundation.value])).toEqual([
      ['a.png', 1 / 3],
      ['b.png', 0],
      ['c.png', 0.5],
      ['d.png', 0],
    ]);
    expect(recs.filter((r) => r.foundation.metric === 'CHAIRs').map((r) => r.foundation.value)).toEqual([1, 0, 1, 0]);
  });

  it('leaves out images whose caption mentions no object (CHAIRi undefined)', () => {
    const r = computeChair([{ itemId: 'x', caption: 'Nothing here.', groundTruth: ['dog'] }], matcher);
    const runs = chairRuns(r, { model: model('A'), datasetName: 'toy', inferMs: 0, source: 'objects' });
    expect(runs.map((x) => [x.metric, x.items.length])).toEqual([
      ['CHAIRi (objects)', 0],
      ['CHAIRs (objects)', 1],
    ]);
  });
});

describe('POPE runs as benchmark records', () => {
  it('stores per-image accuracy for the sampling strategy', () => {
    const qs: PopeQuestion[] = [
      { id: 'a#dog', itemId: 'a.png', object: 'dog', label: 'yes', strategy: 'adversarial' },
      { id: 'a#cat', itemId: 'a.png', object: 'cat', label: 'no', strategy: 'adversarial' },
      { id: 'b#car', itemId: 'b.png', object: 'car', label: 'yes', strategy: 'adversarial' },
      { id: 'b#bus', itemId: 'b.png', object: 'bus', label: 'no', strategy: 'adversarial' },
    ];
    const run = popeRun(scorePope(qs, ['yes', 'yes', 'yes', 'no']), 'adversarial', {
      model: model('A'),
      datasetName: 'toy',
      inferMs: 100,
      derived: false,
    });
    expect(run.kind).toBe('pope');
    expect(run.metric).toBe('accuracy (adversarial)');
    expect(run.higherIsBetter).toBe(true);
    expect(run.items.map((i) => [i.itemId, i.value])).toEqual([
      ['a.png', 0.5],
      ['b.png', 1],
    ]);
  });
});

describe('derived POPE (Florence-2) kept apart from answered POPE', () => {
  const qs: PopeQuestion[] = [
    { id: 'a#dog', itemId: 'a.png', object: 'dog', label: 'yes', strategy: 'random' },
    { id: 'a#cat', itemId: 'a.png', object: 'cat', label: 'no', strategy: 'random' },
    { id: 'b#car', itemId: 'b.png', object: 'car', label: 'yes', strategy: 'random' },
    { id: 'b#bus', itemId: 'b.png', object: 'bus', label: 'no', strategy: 'random' },
  ];
  const meta = { profileId: 'p', appVersion: 'test', createdAt: '2026-12-07T00:00:00.000Z' };
  const answered = popeRun(scorePope(qs, ['yes', 'no', 'yes', 'yes']), 'random', {
    model: model('A'),
    datasetName: 'toy',
    inferMs: 100,
    derived: false,
  });
  const derived = popeRun(scorePope(qs, ['yes', 'no', 'no', 'no']), 'random', {
    model: model('F'),
    datasetName: 'toy',
    inferMs: 100,
    derived: true,
  });

  it('names derived POPE metrics distinctly', () => {
    expect(answered.metric).toBe('accuracy (random)');
    expect(derived.metric).toBe('accuracy (random, derived)');
  });

  it('gives derived and answered runs different metric keys, so they are not paired', () => {
    const records = [...toBenchmarkRecords(answered, meta), ...toBenchmarkRecords(derived, meta)];
    const keys = compareMetricsFor(records).map((m) => m.key);
    expect(keys).toEqual(expect.arrayContaining(['fm:pope:accuracy (random)', 'fm:pope:accuracy (random, derived)']));
    for (const key of ['fm:pope:accuracy (random)', 'fm:pope:accuracy (random, derived)'] as const) {
      const p = pairedMetricValues(records, 'A@q8', 'F@q8', key);
      expect(p.n).toBe(0);
    }
  });
});

describe('hallucination metrics in the paired leaderboard', () => {
  const records = [...recordsFor('A'), ...recordsFor('B')];

  it('offers the stored foundation metrics with their direction', () => {
    const opts = compareMetricsFor(records);
    const chairI = opts.find((m) => m.key === 'fm:chair:CHAIRi');
    expect(chairI).toMatchObject({ label: 'CHAIR · CHAIRi', higherIsBetter: false, perCase: true, task: 'foundation' });
    expect(opts.map((m) => m.key)).toEqual(['fm:chair:CHAIRi', 'fm:chair:CHAIRs']);
    expect(defaultCompareMetric(records, { perCase: true })).toBe('fm:chair:CHAIRi');
  });

  it('pairs per-image values by image and runs the paired t-test', () => {
    const maps = metricMapsByModel(records, 'fm:chair:CHAIRs');
    expect([...maps.keys()].sort()).toEqual(['A@q8', 'B@q8']);
    expect([...maps.get('B@q8')!.values()]).toEqual([1, 1, 0, 1]);
    const p = pairedMetricValues(records, 'A@q8', 'B@q8', 'fm:chair:CHAIRi');
    expect(p.n).toBe(4);
    expect(p.unit).toBe('case');
    expect(describePairs(p)).toContain('4 paired cases · CHAIR · CHAIRi');
    const chairI = metricMapsByModel(records, 'fm:chair:CHAIRi');
    const lb = pairedLeaderboard(
      [...chairI].map(([id, values]) => ({ id, values })),
      { higherIsBetter: false },
    );
    // A has the lower (better) mean CHAIRi, so it is listed first: A − B per image.
    const want = pairedTTest([1 / 3, 0, 0.5, 0], [0.5, 1 / 3, 0, 0.5]);
    expect(lb.comparisons[0]!.a).toBe('A@q8');
    expect(lb.rows[0]!.id).toBe('A@q8');
    expect(lb.comparisons[0]!.test!.t).toBeCloseTo(want.t, 12);
    expect(lb.comparisons[0]!.test!.pTwoSided).toBeCloseTo(want.pTwoSided, 12);
  });

  it('keeps segmentation and classification metrics as they were', () => {
    expect(compareMetricsFor([]).map((m) => m.key)).toEqual(['dice', 'iou', 'hd95', 'assd', 'auroc', 'brier']);
  });
});
