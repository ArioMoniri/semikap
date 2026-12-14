/**
 * The comparison's pair within each subgroup: the verdict's paired test on the
 * group's shared cases, "Too few cases" (no interval) below the minimum units.
 */
import { describe, expect, it } from 'vitest';
import { segRowsToRecords } from '../src/lib/benchmark/import-records';
import { subgroupPairs } from '../src/lib/benchmark/subgroup-pairs';
import { compareMetricsFor } from '../src/lib/eval/compare-records';
import { MIN_VERDICT_UNITS } from '../src/lib/benchmark/verdict';
import type { SegResultRow } from '../src/lib/stats/results-import';

const wobble = (i: number) => Math.sin(i * 12.9898) % 1;

describe('subgroupPairs', () => {
  const rows: SegResultRow[] = [];
  for (let i = 0; i < 30; i++) {
    const caseId = `case${String(i).padStart(3, '0')}`;
    rows.push({ caseId, model: 'Alpha', dice: 0.85 + 0.01 * wobble(i) });
    rows.push({ caseId, model: 'Beta', dice: 0.8 + 0.01 * wobble(i + 40) });
  }
  const recs = segRowsToRecords(rows, { profileId: 'p', appVersion: 'x', datasetName: 't.csv', importId: 't' });
  // 24 CT cases, 6 MR cases.
  for (const r of recs) r.case.meta = { ...r.case.meta, modality: Number(r.case.caseId.slice(4)) < 24 ? 'CT' : 'MR' };
  const meta = compareMetricsFor(recs).find((m) => m.key === 'dice')!;
  const out = subgroupPairs(recs, 'modality', {
    pair: { a: 'Alpha@imported', b: 'Beta@imported' },
    metric: meta,
    alpha: 0.05,
    adjust: 'holm',
    margin: 0,
    nameOf: (id) => id.replace('@imported', ''),
  });

  it('tests each group on its own shared cases, oriented a − b', () => {
    expect(out.map((g) => [g.key, g.n])).toEqual([
      ['CT', 24],
      ['MR', 6],
    ]);
    const ct = out[0]!.verdict!;
    expect(ct.chip).toBe('clear');
    expect(ct.better).toBe('Alpha');
    expect(ct.evidence.meanDiff).toBeGreaterThan(0);
    expect(ct.evidence.family).toBe(1);
  });

  it('says Too few cases below the minimum units', () => {
    expect(6).toBeLessThan(MIN_VERDICT_UNITS);
    expect(out[1]!.verdict!.chip).toBe('too-few');
  });

  it('is empty when a model of the pair has no values', () => {
    expect(subgroupPairs(recs, 'modality', { pair: { a: 'Alpha@imported', b: 'Gamma@imported' }, metric: meta, alpha: 0.05, adjust: 'holm', margin: 0 })).toEqual([]);
  });
});
