/**
 * Bridge from stored benchmark records to per-model, per-case metric maps for the
 * paired comparison in ../stats/paired-t. One value per (model, case): the mean of
 * the metric over the record's labels; a later record for the same model and case
 * replaces an earlier one (re-runs supersede).
 */

import type { BenchmarkRecord } from '../benchmark/types';

export type CompareMetric = 'dice' | 'iou' | 'hd95' | 'assd' | 'auroc';

export const COMPARE_METRICS: readonly { key: CompareMetric; label: string; higherIsBetter: boolean }[] = [
  { key: 'dice', label: 'Dice', higherIsBetter: true },
  { key: 'iou', label: 'IoU', higherIsBetter: true },
  { key: 'hd95', label: 'HD95 (mm)', higherIsBetter: false },
  { key: 'assd', label: 'ASSD (mm)', higherIsBetter: false },
  { key: 'auroc', label: 'AUROC', higherIsBetter: true },
];

export function recordModelKey(r: BenchmarkRecord): string {
  return `${r.model.name}@${r.model.version}`;
}

/** Per-record metric value (label-averaged for segmentation); undefined when absent. */
export function recordMetric(r: BenchmarkRecord, m: CompareMetric): number | undefined {
  if (m === 'auroc') {
    const v = r.classification?.auroc;
    return v !== undefined && Number.isFinite(v) ? v : undefined;
  }
  const seg = r.segmentation;
  if (!seg || seg.length === 0) return undefined;
  const vals = seg
    .map((s) => (m === 'dice' ? s.dice : m === 'iou' ? s.iou : m === 'hd95' ? s.hd95Mm : s.assdMm))
    .filter((v) => Number.isFinite(v));
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : undefined;
}

/** model key → (case id → metric value), in record order. */
export function metricMapsByModel(
  records: readonly BenchmarkRecord[],
  metric: CompareMetric,
): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const r of records) {
    const v = recordMetric(r, metric);
    if (v === undefined) continue;
    const k = recordModelKey(r);
    if (!out.has(k)) out.set(k, new Map());
    out.get(k)!.set(r.case.caseId, v);
  }
  return out;
}
