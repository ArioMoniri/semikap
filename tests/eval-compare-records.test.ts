import { describe, expect, it } from 'vitest';
import { metricMapsByModel, recordMetric } from '../src/lib/eval/compare-records';
import { segRowsToRecords } from '../src/lib/benchmark/import-records';
import { parseSegResultsCsv } from '../src/lib/stats/results-import';
import { pairedLeaderboard } from '../src/lib/stats/paired-t';

const CSV = [
  'caseId,model,dice,hd95',
  'c1,A,0.9,3',
  'c1,B,0.8,5',
  'c2,A,0.85,4',
  'c2,B,0.83,',
  'c3,A,0.7,6',
  'c3,B,0.6,9',
  'c4,B,0.5,10',
].join('\n');

const records = segRowsToRecords(parseSegResultsCsv(CSV), { profileId: 'p', appVersion: 'test' });

describe('metricMapsByModel', () => {
  it('builds per-model case maps from imported records', () => {
    const m = metricMapsByModel(records, 'dice');
    expect([...m.keys()]).toEqual(['A@imported', 'B@imported']);
    expect(m.get('B@imported')!.get('c4')).toBe(0.5);
    expect(m.get('A@imported')!.size).toBe(3);
  });
  it('skips missing optional metrics', () => {
    const m = metricMapsByModel(records, 'hd95');
    expect(m.get('B@imported')!.has('c2')).toBe(false);
    expect(recordMetric(records[0]!, 'auroc')).toBeUndefined();
  });
  it('feeds the paired leaderboard with unpaired cases reported', () => {
    const m = metricMapsByModel(records, 'dice');
    const lb = pairedLeaderboard([...m].map(([id, values]) => ({ id, values })));
    const c = lb.comparisons[0]!;
    expect(c.a).toBe('A@imported');
    expect(c.alignment.n).toBe(3);
    expect(c.alignment.onlyB).toEqual(['c4']);
    expect(c.test!.meanDiff).toBeCloseTo((0.1 + 0.02 + 0.1) / 3, 12);
  });
});
