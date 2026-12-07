import { describe, expect, it } from 'vitest';
import { exampleResultsFile } from '../src/lib/benchmark/example-results';
import { pairSegResults, parseClsResultsFile, parseSegResultsFile } from '../src/lib/stats/results-import';
import { deLongTest } from '../src/lib/stats/roc-compare';
import { pairedTTest } from '../src/lib/stats/paired-t';
import { classificationRunRecord, compareClassificationRuns } from '../src/lib/eval/compare-records';

// Reference values: scipy 1.18 (stats.ttest_rel, t.ppf) and a DeLong
// implementation following pROC::roc.test (Sun & Xu midranks), on the same files.

describe('examples/results/segmentation-results.csv', () => {
  it('24 cases × 2 models; paired Dice difference matches scipy.stats.ttest_rel', async () => {
    const f = exampleResultsFile('segmentation');
    const rows = await parseSegResultsFile(f.name, f.bytes);
    expect(rows).toHaveLength(48);
    expect(new Set(rows.map((r) => r.patientId)).size).toBe(18);
    const p = pairSegResults(rows, 'nnUNet-3d', 'UNet-baseline', 'dice');
    expect(p.diffs).toHaveLength(24);
    const t = pairedTTest(p.a, p.b);
    expect(t.meanA).toBeCloseTo(0.8760417, 6);
    expect(t.meanB).toBeCloseTo(0.8412917, 6);
    expect(t.t).toBeCloseTo(8.202011822173224, 9);
    expect(t.pTwoSided).toBeCloseTo(2.788728077768251e-8, 12);
    expect(t.ciLow).toBeCloseTo(0.025985582986149017, 9);
    expect(t.ciHigh).toBeCloseTo(0.04351441701385099, 9);
  });
});

describe('examples/results/classification-results.csv', () => {
  it('80 cases, 64 patients, 28 positive; DeLong ΔAUC with CI', async () => {
    const f = exampleResultsFile('classification');
    const rows = await parseClsResultsFile(f.name, f.bytes);
    expect(rows).toHaveLength(80);
    expect(rows.filter((r) => r.label === 1)).toHaveLength(28);
    expect(new Set(rows.map((r) => r.patientId)).size).toBe(64);
    const d = deLongTest(
      rows.map((r) => r.label),
      rows.map((r) => r.scoreA),
      rows.map((r) => r.scoreB),
    );
    expect(d.auc1).toBeCloseTo(0.9364697802197802, 12);
    expect(d.auc2).toBeCloseTo(0.7675137362637363, 12);
    expect(d.z).toBeCloseTo(3.575720434255242, 9);
    expect(d.pValue).toBeCloseTo(0.00034926473760725366, 6); // normal-CDF approximation: ~1e-7 absolute
    expect(d.ciLow).toBeCloseTo(0.07634596237588692, 9);
    expect(d.ciHigh).toBeCloseTo(0.2615661255362009, 9);
    expect(d.auc1Ci[0]).toBeCloseTo(0.8859422258508182, 9);
    expect(d.auc2Ci[1]).toBeCloseTo(0.8755745937893022, 9);
  });

  it('as two stored runs: patient-cluster resampling, per-case Brier matches ttest_rel', async () => {
    const f = exampleResultsFile('classification');
    const rows = await parseClsResultsFile(f.name, f.bytes);
    const run = (name: string, pick: 'scoreA' | 'scoreB') =>
      classificationRunRecord({
        profileId: 'p',
        appVersion: 't',
        modelName: name,
        datasetName: f.name,
        cases: rows.map((r) => ({ caseId: r.caseId, label: r.label, score: r[pick], ...(r.patientId ? { patientId: r.patientId } : {}) })),
        id: name,
        createdAt: '2026-01-01T00:00:00Z',
      });
    const cmp = compareClassificationRuns([run('A', 'scoreA'), run('B', 'scoreB')], 'A@run', 'B@run');
    expect(cmp.n).toBe(80);
    expect(cmp.resampling).toBe('patient-cluster');
    expect(cmp.patients).toBe(64);
    expect(cmp.auc.aucDiff).toBeCloseTo(0.1689560439560439, 9);
    expect(cmp.brier.scoreA).toBeCloseTo(0.134049125, 9);
    expect(cmp.brier.scoreB).toBeCloseTo(0.20411155, 9);
    expect(cmp.brier.meanDiff).toBeCloseTo(-0.070062425, 9);
    expect(cmp.brier.clusters).toBe(64);
    // scipy.stats.ttest_rel on the per-case squared errors.
    expect(cmp.brier.t.t).toBeCloseTo(-3.8065874287115955, 9);
    expect(cmp.brier.t.pTwoSided).toBeCloseTo(0.0002767619381960113, 9);
    expect(cmp.brier.t.ciLow).toBeCloseTo(-0.10669780279761013, 9);
    expect(cmp.brier.t.ciHigh).toBeCloseTo(-0.03342704720238987, 9);
    expect(cmp.brier.ciLow).toBeLessThan(cmp.brier.meanDiff);
    expect(cmp.brier.ciHigh).toBeGreaterThan(cmp.brier.meanDiff);
  });
});
