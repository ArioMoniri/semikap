import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  classificationRunRecord,
  compareClassificationRuns,
  compareMetricsFor,
  defaultCompareMetric,
  describeClassificationComparison,
  metricMapsByModel,
  pairClassificationRuns,
  pairedMetricValues,
} from '../src/lib/eval/compare-records';
import { parseClsResultsCsv, parseSegResultsCsv } from '../src/lib/stats/results-import';
import { segRowsToRecords } from '../src/lib/benchmark/import-records';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';

const cls = parseClsResultsCsv(readFileSync('examples/results/classification-results.csv', 'utf8'));
const seg = segRowsToRecords(parseSegResultsCsv(readFileSync('examples/results/segmentation-results.csv', 'utf8')), {
  profileId: 'p',
  appVersion: 't',
});

function run(name: string, pick: 'scoreA' | 'scoreB', withPatients = true): BenchmarkRecord {
  return classificationRunRecord({
    profileId: 'p',
    appVersion: 't',
    modelName: name,
    datasetName: 'classification-results.csv',
    cases: cls.map((r) => ({
      caseId: r.caseId,
      label: r.label,
      score: r[pick],
      ...(withPatients && r.patientId ? { patientId: r.patientId } : {}),
    })),
    id: `run-${name}`,
    createdAt: '2026-12-07T00:00:00.000Z',
  });
}
const runs = [run('Alpha', 'scoreA'), run('Beta', 'scoreB')];

describe('the default metric follows the task', () => {
  it('classification runs default to AUC/Brier, never Dice', () => {
    expect(defaultCompareMetric(runs)).toBe('auroc');
    expect(compareMetricsFor(runs).map((m) => m.key)).toEqual(['auroc', 'brier']);
  });
  it('segmentation records default to Dice', () => {
    expect(defaultCompareMetric(seg)).toBe('dice');
    expect(compareMetricsFor(seg).map((m) => m.key)).toEqual(['dice', 'iou', 'hd95', 'assd']);
  });
  it('mixed sets list both tasks, segmentation first', () => {
    expect(defaultCompareMetric([...seg, ...runs])).toBe('dice');
    expect(compareMetricsFor([...seg, ...runs]).map((m) => m.key)).toEqual(['dice', 'iou', 'hd95', 'assd', 'auroc', 'brier']);
  });
  it('an empty set falls back to Dice', () => {
    expect(defaultCompareMetric([])).toBe('dice');
  });
  it('AUROC has no per-case values (one per run); Brier and the segmentation metrics do', () => {
    const perCase = Object.fromEntries(compareMetricsFor([...seg, ...runs]).map((m) => [m.key, m.perCase]));
    expect(perCase).toEqual({ dice: true, iou: true, hd95: true, assd: true, auroc: false, brier: true });
  });
});

describe('per-case values and n for classification runs', () => {
  it('Brier is per case (n = 80 cases), not per run', () => {
    const maps = metricMapsByModel(runs, 'brier');
    expect(maps.get('Alpha@run')!.size).toBe(80);
    const p = pairedMetricValues(runs, 'Alpha@run', 'Beta@run', 'brier');
    expect(p.n).toBe(80);
    expect(p.unit).toBe('case');
    // Mean per-case Brier: NumPy reference.
    const mean = (x: number[]) => x.reduce((s, v) => s + v, 0) / x.length;
    expect(mean(p.a)).toBeCloseTo(0.134049125, 12);
    expect(mean(p.b)).toBeCloseTo(0.20411155, 12);
  });
  it('AUROC from runs is one value per run, and the pairing says so', () => {
    const p = pairedMetricValues(runs, 'Alpha@run', 'Beta@run', 'auroc');
    expect(p.n).toBe(1);
    expect(p.unit).toBe('run');
  });
  it('segmentation pairs are cases', () => {
    const p = pairedMetricValues(seg, 'nnUNet-3d@imported', 'UNet-baseline@imported', 'dice');
    expect(p.n).toBe(24);
    expect(p.unit).toBe('case');
  });
});

describe('compareClassificationRuns: DeLong with CI, paired Brier, and the resampling used', () => {
  it('prints the DeLong p with four decimals and a "< 0.0001" floor', () => {
    const r = compareClassificationRuns(runs, 'Alpha@run', 'Beta@run');
    expect(describeClassificationComparison(r).join('\n')).toMatch(/z 3\.576, p 0\.0003$/m);
    const tiny = { ...r, auc: { ...r.auc, pValue: 1e-9 } };
    expect(describeClassificationComparison(tiny).join('\n')).toMatch(/, p < 0\.0001$/m);
  });

  // References (examples/results/classification-results.csv): independent NumPy DeLong
  // with scipy.stats.norm; scipy.stats.ttest_rel for the per-case Brier differences.
  it('matches the NumPy/SciPy reference', () => {
    const r = compareClassificationRuns(runs, 'Alpha@run', 'Beta@run');
    expect(r.n).toBe(80);
    expect(r.nPos).toBe(28);
    expect(r.nNeg).toBe(52);
    expect(r.auc.auc1).toBeCloseTo(0.9364697802197802, 12);
    expect(r.auc.auc2).toBeCloseTo(0.7675137362637363, 12);
    expect(r.auc.aucDiff).toBeCloseTo(0.1689560439560439, 12);
    expect(r.auc.ciLow).toBeCloseTo(0.07634596237588692, 7);
    expect(r.auc.ciHigh).toBeCloseTo(0.2615661255362009, 7);
    expect(r.auc.z).toBeCloseTo(3.575720434255242, 8);
    expect(r.auc.pValue).toBeCloseTo(0.00034926473760725366, 6);
    expect(r.auc.auc1Ci[0]).toBeCloseTo(0.8859422258508182, 7);
    expect(r.auc.auc2Ci[1]).toBeCloseTo(0.8755745937893022, 7);
    expect(r.brier.scoreA).toBeCloseTo(0.134049125, 12);
    expect(r.brier.scoreB).toBeCloseTo(0.20411155, 12);
    expect(r.brier.meanDiff).toBeCloseTo(-0.070062425, 12);
    expect(r.brier.t.t).toBeCloseTo(-3.8065874287115955, 8);
    expect(r.brier.t.pTwoSided).toBeCloseTo(0.0002767619381960113, 8);
    expect(r.brier.t.ciLow).toBeCloseTo(-0.10669780279761013, 8);
    expect(r.brier.t.ciHigh).toBeCloseTo(-0.03342704720238987, 8);
    expect(r.brier.test).toMatch(/Brier/);
  });

  it('uses the patient-level cluster bootstrap when patient ids are stored (16 patients have 2 cases)', () => {
    const r = compareClassificationRuns(runs, 'Alpha@run', 'Beta@run');
    expect(r.resampling).toBe('patient-cluster');
    expect(r.brier.resampling).toBe('patient-cluster');
    expect(r.brier.clusters).toBe(64);
    expect(r.patients).toBe(64);
    expect(r.brier.ciLow).toBeLessThan(r.brier.meanDiff);
    expect(r.brier.ciHigh).toBeGreaterThan(r.brier.meanDiff);
    expect(r.notes.join(' ')).toMatch(/DeLong treats cases as independent/);
  });

  it('falls back to the case bootstrap, and says so, when no patient ids are stored', () => {
    const plain = [run('Alpha', 'scoreA', false), run('Beta', 'scoreB', false)];
    const r = compareClassificationRuns(plain, 'Alpha@run', 'Beta@run');
    expect(r.resampling).toBe('case');
    expect(r.brier.clusters).toBe(80);
    expect(r.notes.join(' ')).toMatch(/No patient ids/);
  });

  it('a case without a patient id counts as its own patient', () => {
    const [a, b] = [run('Alpha', 'scoreA'), run('Beta', 'scoreB')];
    for (const r of [a, b]) delete r.classificationCases![0]!.patientId; // cxr001 shared P001 with cxr065
    const p = pairClassificationRuns([a, b], 'Alpha@run', 'Beta@run');
    expect(p.patients).toHaveLength(80);
    expect(new Set(p.patients).size).toBe(65);
  });
});
