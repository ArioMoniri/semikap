import { describe, expect, it } from 'vitest';
import {
  classificationRunRecord,
  metricMapsByModel,
  pairClassificationRuns,
  patientOfCase,
  recordMetric,
} from '../src/lib/eval/compare-records';
import { segRowsToRecords } from '../src/lib/benchmark/import-records';
import { parseClsResultsCsv, parseSegResultsCsv } from '../src/lib/stats/results-import';
import { pairedLeaderboard } from '../src/lib/stats/paired-t';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';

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
  it('keeps a missing value as NaN so the comparison reports it, and drops models without the metric', () => {
    const m = metricMapsByModel(records, 'hd95');
    expect(Number.isNaN(m.get('B@imported')!.get('c2'))).toBe(true);
    expect(recordMetric(records[0]!, 'auroc')).toBeUndefined();
    expect(metricMapsByModel(records, 'assd').size).toBe(0);
    const lb = pairedLeaderboard([...m].map(([id, values]) => ({ id, values })), { higherIsBetter: false });
    expect(lb.comparisons[0]!.alignment.nonFinite).toEqual(['c2']);
  });
  it('a case where any label has no surface distance is not averaged over the remaining labels', () => {
    const r = structuredClone(records[0]!) as BenchmarkRecord;
    r.segmentation = [r.segmentation![0]!, { ...r.segmentation![0]!, label: 2, hd95Mm: NaN }];
    expect(Number.isNaN(recordMetric(r, 'hd95')!)).toBe(true);
    expect(recordMetric(r, 'dice')).toBeCloseTo(0.9, 12);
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

describe('patient ids', () => {
  it('are read from an optional patientId column and exposed per case', () => {
    const rows = parseSegResultsCsv(['caseId,patientId,model,dice', 'l1,P1,A,0.9', 'l2,P1,A,0.8', 'l3,P2,A,0.7'].join('\n'));
    expect(rows[0]!.patientId).toBe('P1');
    const recs = segRowsToRecords(rows, { profileId: 'p', appVersion: 't' });
    expect(recs[1]!.case.patientId).toBe('P1');
    const of = patientOfCase(recs);
    expect(of('l2')).toBe('P1');
    expect(of('l3')).toBe('P2');
    expect(of('unknown')).toBeUndefined();
  });
});

describe('stored classification runs', () => {
  const cls = parseClsResultsCsv(
    ['caseId,patientId,label,scoreA,scoreB', 'x1,P1,1,0.9,0.6', 'x2,P1,0,0.2,0.4', 'x3,P2,1,0.7,0.8'].join('\n'),
  );
  const runA = classificationRunRecord({
    profileId: 'p',
    appVersion: 't',
    modelName: 'Alpha',
    datasetName: 'cxr.csv',
    cases: cls.map((r) => ({ caseId: r.caseId, label: r.label, score: r.scoreA, patientId: r.patientId })),
    id: 'run-a',
    createdAt: '2026-01-01T00:00:00.000Z',
  });
  const runB = classificationRunRecord({
    profileId: 'p',
    appVersion: 't',
    modelName: 'Beta',
    datasetName: 'cxr.csv',
    cases: cls.slice(0, 2).map((r) => ({ caseId: r.caseId, label: r.label, score: r.scoreB })),
    id: 'run-b',
    createdAt: '2026-01-01T00:00:00.000Z',
  });

  it('stores per-case label and score with aggregate metrics', () => {
    expect(runA.task).toBe('classification');
    expect(runA.classificationCases).toHaveLength(3);
    expect(runA.classification!.auroc).toBeCloseTo(1, 12);
    expect(runA.classificationCases![0]).toEqual({ caseId: 'x1', label: 1, score: 0.9, patientId: 'P1' });
    expect(recordMetric(runA, 'auroc')).toBeCloseTo(1, 12);
  });

  it('pairs two stored runs by case id and reports unpaired cases', () => {
    const p = pairClassificationRuns([runA, runB], 'Alpha@run', 'Beta@run');
    expect(p.caseIds).toEqual(['x1', 'x2']);
    expect(p.labels).toEqual([1, 0]);
    expect(p.scoresA).toEqual([0.9, 0.2]);
    expect(p.scoresB).toEqual([0.6, 0.4]);
    expect(p.onlyA).toEqual(['x3']);
    expect(p.patients).toEqual(['P1', 'P1']);
  });

  it('refuses to pair cases whose labels disagree between runs', () => {
    const bad = structuredClone(runB) as BenchmarkRecord;
    bad.classificationCases![0]!.label = 0;
    expect(() => pairClassificationRuns([runA, bad], 'Alpha@run', 'Beta@run')).toThrow(/x1.*label/);
  });

  it('old records without per-case scores are simply not offered', () => {
    const old = structuredClone(runA) as BenchmarkRecord;
    delete old.classificationCases;
    expect(() => pairClassificationRuns([old, runB], 'Alpha@run', 'Beta@run')).toThrow(/no per-case scores/);
  });
});
