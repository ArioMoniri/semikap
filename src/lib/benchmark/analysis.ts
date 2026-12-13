/**
 * What Evaluate's Analysis page shows, computed from the results that count
 * (each model's newest per case). Pure, and split by what each part depends
 * on, so the page keeps each part until its own inputs change (issue #161:
 * the page used to redo all of it on every render, about 47 s at 50,000 rows):
 *
 * - `analysisBase(records)`: completeness, concordance, volume agreement,
 *   runtime histogram, failures and the case review rows (unsorted);
 * - `analysisSubgroups(records, key, base)`: the subgroup tables per model and
 *   the subgroup forest, for one grouping key;
 * - the review rows sorted by the chosen column (`sortRows`).
 */
import { summarizeCompleteness } from './completeness';
import { subgroupByModel, type SubgroupCell, type SubgroupKey } from './subgroup';
import { displayNames } from './verdict';
import { casePairing, recordModelKey } from '../eval/compare-records';
import { concordanceFromRecords } from './concordance';
import { caseReviewRows } from './case-review';
import { summarizeFailures } from './failure';
import { blandAltman, pearson, volumePairs } from '../plots/agreement';
import { histogram, forestFromGroups } from '../plots/distributions';
import type { BenchmarkRecord } from './types';
import { pushTo } from '../collections/group';

/** Group value for a record under the selected subgroup key (mirrors subgroup.ts). */
function keyOf(r: BenchmarkRecord, key: SubgroupKey): string {
  const m = r.case.meta;
  if (key === 'contrast') return m?.contrast === undefined ? 'unknown' : m.contrast ? 'contrast' : 'non-contrast';
  if (key === 'ageBand') {
    const a = m?.ageYears;
    if (a === undefined) return 'unknown';
    if (a < 30) return '<30';
    if (a < 50) return '30-49';
    if (a < 70) return '50-69';
    return '70+';
  }
  const v = m?.[key];
  return v === undefined || v === null ? 'unknown' : String(v);
}

function macroDice(r: BenchmarkRecord): number {
  const vals = (r.segmentation ?? []).map((s) => s.dice).filter((n) => Number.isFinite(n));
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : NaN;
}

export type AnalysisBase = ReturnType<typeof analysisBase>;

/** The parts of the Analysis page that do not depend on the subgroup key or the sort column. */
export function analysisBase(records: BenchmarkRecord[]) {
  const completeness = summarizeCompleteness(records);
  const caseKey = casePairing(records);
  const nameOf = displayNames([...new Set(records.map(recordModelKey))]);
  const severalModels = completeness.summary.models > 1;
  const concordance = concordanceFromRecords(records);
  // Volume agreement (Bland-Altman + correlation) per scored label: in mL when
  // every label carries volumes, otherwise voxel counts. Imported (metric-only)
  // records carry NaN voxel counts and are left out.
  const volume = volumePairs(records.flatMap((r) => r.segmentation ?? []));
  const volPairs = volume.pairs;
  const ba = volPairs.length >= 2 ? blandAltman(volPairs) : null;
  const corr = volPairs.length >= 2 ? pearson(volPairs) : NaN;
  const runtimeBins = histogram(
    records.map((r) => r.runtime.inferMs).filter((n) => Number.isFinite(n)),
    8
  );
  // Case-level review (doc §4.6) + failure-mode summary (doc §4.5).
  const reviewRows = caseReviewRows(records);
  const failures = summarizeFailures(records);
  const failureKinds = Object.entries(failures.byKind).filter(([k, n]) => k !== 'none' && n > 0);
  return { completeness, caseKey, nameOf, severalModels, concordance, volume, ba, corr, runtimeBins, reviewRows, failures, failureKinds };
}

/**
 * Subgroups per model, then per group: models are never pooled, each case
 * counts once per model (a re-run replaces the earlier record), and each cell
 * has its n of distinct cases and a 95% CI. Plus the subgroup forest (mean
 * Dice and 95% CI per model and group).
 */
export function analysisSubgroups(records: BenchmarkRecord[], subKey: SubgroupKey, base: Pick<AnalysisBase, 'caseKey' | 'nameOf' | 'severalModels'>) {
  const { caseKey, nameOf, severalModels } = base;
  const byMetric = {
    dice: subgroupByModel(records, subKey, 'dice', { caseKey }),
    iou: subgroupByModel(records, subKey, 'iou', { caseKey }),
    hd95: subgroupByModel(records, subKey, 'hd95Mm', { caseKey }),
  };
  const cell = (m: keyof typeof byMetric, model: string, key: string): SubgroupCell | undefined =>
    byMetric[m].find((g) => g.model === model)?.rows.find((r) => r.key === key);
  const subgroupRows = byMetric.dice.flatMap((g) =>
    g.rows.map((r) => ({ model: g.model, key: r.key, dice: r, iou: cell('iou', g.model, r.key), hd95: cell('hd95', g.model, r.key) }))
  );
  const groupMap = new Map<string, number[]>();
  for (const r of records) {
    if (r.task !== 'segmentation' || !r.segmentation) continue;
    const d = macroDice(r);
    if (!Number.isFinite(d)) continue;
    const k = severalModels ? `${nameOf(recordModelKey(r))}: ${keyOf(r, subKey)}` : keyOf(r, subKey);
    pushTo(groupMap, k, d);
  }
  const forestRows = forestFromGroups([...groupMap].map(([label, values]) => ({ label, values })));
  return { subgroupRows, forestRows };
}
