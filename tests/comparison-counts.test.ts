/**
 * One counted set across a saved comparison's tabs: with a file imported twice
 * (siteA) and another file sharing its case ids (siteB), Summary, Cases,
 * Statistics and Subgroups all count 48 cases, never 24 and never 96.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseSegResultsCsv } from '../src/lib/stats/results-import';
import { segRowsToRecords } from '../src/lib/benchmark/import-records';
import { boundResults, pairedAtDefaults } from '../src/lib/benchmark/comparison-verdict';
import { newestPerCase } from '../src/lib/benchmark/result-sets';
import { caseCount, compareMetricsFor, metricMapsByModel } from '../src/lib/eval/compare-records';
import { casesByDisagreement } from '../src/lib/benchmark/comparison-summary';
import { subgroupByModel } from '../src/lib/benchmark/subgroup';
import { subgroupPairs } from '../src/lib/benchmark/subgroup-pairs';
import { summarizeCompleteness } from '../src/lib/benchmark/completeness';
import { summarizeByTask } from '../src/lib/benchmark/task-summary';
import type { Comparison } from '../src/lib/benchmark/comparisons';

const rows = parseSegResultsCsv(readFileSync('examples/results/segmentation-results.csv', 'utf8').trim());
const imp = (name: string, id: string, at: string) =>
  segRowsToRecords(rows, { profileId: 'p', appVersion: 'x', datasetName: name, importId: id, createdAt: at });

describe('a comparison of two files with the same case ids, one imported twice', () => {
  const all = [
    ...imp('siteA.csv', 'a1', '2026-01-01T00:00:00Z'),
    ...imp('siteA.csv', 'a2', '2026-01-02T00:00:00Z'),
    ...imp('siteB.csv', 'b1', '2026-01-03T00:00:00Z'),
  ];
  const c = {
    id: 'cmp-0011223344556677',
    results: { store: 'benchmark-records', recordIds: all.map((r) => r.id) },
    cases: 48,
    models: [{ id: 'nnUNet-3d@imported' }, { id: 'UNet-baseline@imported' }],
  } as unknown as Comparison;
  const bound = boundResults(c, all);
  const counted = newestPerCase(bound.all);
  const recs = counted.records;

  it('sets the repeated import aside and keeps the two files apart', () => {
    expect(bound.all).toHaveLength(144);
    expect(recs).toHaveLength(96);
    expect(counted.setAside).toBe(48);
  });

  it('counts 48 cases on Summary, Cases, Statistics and Subgroups', () => {
    // Summary: the saved count, and the list's verdict on the same results.
    expect(caseCount(recs)).toBe(48);
    expect(pairedAtDefaults(bound.records)?.verdict.perMetric[0]?.evidence.n).toBe(48);
    // Cases: one row per case.
    const maps = metricMapsByModel(recs, 'dice');
    expect(casesByDisagreement(maps, [...maps.keys()])).toHaveLength(48);
    // Statistics: the runs table's case count.
    expect(summarizeByTask(recs).segmentation.cases).toBe(48);
    // Subgroups: per model, and the pair within each group, and completeness under More analysis.
    for (const g of subgroupByModel(recs, 'modality', 'dice')) expect(g.rows.reduce((s, r) => s + r.n, 0)).toBe(48);
    const meta = compareMetricsFor(recs).find((m) => m.key === 'dice')!;
    const pairs = subgroupPairs(recs, 'modality', {
      pair: { a: 'nnUNet-3d@imported', b: 'UNet-baseline@imported' },
      metric: meta,
      alpha: 0.05,
      adjust: 'holm',
      margin: 0,
    });
    expect(pairs.reduce((s, p) => s + p.n, 0)).toBe(48);
    expect(summarizeCompleteness(recs).summary.cases).toBe(48);
  });

  it('counts the same 48 from every result when Subgroups is given the repeats too', () => {
    // Subgroups keys cases as the paired tests do, so siteB does not overwrite siteA.
    for (const g of subgroupByModel(newestPerCase(all).records, 'modality', 'dice')) expect(g.rows.reduce((s, r) => s + r.n, 0)).toBe(48);
  });
});
