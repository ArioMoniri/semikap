/**
 * Subgroup analysis (Phase 3): stratify segmentation benchmark records by a
 * case-metadata field and report mean overlap/latency per subgroup.
 *
 * Pure functions, no DOM/network. Each record is first macro-averaged across
 * its per-label Dice/IoU/HD95 (ignoring NaN), then those per-record values are
 * averaged within each subgroup (again ignoring NaN). This mirrors the
 * case-then-group averaging used by `summarizeSegmentation` in ./types.
 */

import type { BenchmarkRecord } from './types';
import { studentTQuantile } from '../stats/paired-t';
import { casePairing, type CasePairing } from '../eval/compare-records';
import { pushTo } from '../collections/group';

/** Metadata field a set of records can be stratified by. */
export type SubgroupKey =
  | 'modality'
  | 'bodyPart'
  | 'contrast'
  | 'manufacturer'
  | 'sex'
  | 'ageBand';

/** The fields a set of records can be grouped by, in the order offered. */
export const SUBGROUP_KEYS: readonly SubgroupKey[] = ['modality', 'bodyPart', 'contrast', 'manufacturer', 'sex', 'ageBand'];

/** One stratum: its bucket label, size, and mean metrics (NaN if none finite). */
export interface Subgroup {
  key: string;
  count: number;
  meanDice: number;
  meanIou: number;
  meanHd95Mm: number;
  meanInferMs: number;
}

/** Arithmetic mean of the finite entries; NaN when none are finite. */
function mean(nums: number[]): number {
  const valid = nums.filter((n) => Number.isFinite(n));
  return valid.length === 0 ? NaN : valid.reduce((s, v) => s + v, 0) / valid.length;
}

/** Bucket a patient age (years) into a coarse band; 'unknown' when undefined. */
function ageBand(years: number | undefined): string {
  if (years === undefined) return 'unknown';
  if (years < 30) return '<30';
  if (years < 50) return '30-49';
  if (years < 70) return '50-69';
  return '70+';
}

/** Resolve the grouping bucket for one record under the requested key. */
export function bucketOf(rec: BenchmarkRecord, key: SubgroupKey): string {
  const meta = rec.case.meta;
  if (key === 'ageBand') return ageBand(meta?.ageYears);
  if (key === 'contrast') {
    const c = meta?.contrast;
    return c === undefined ? 'unknown' : c ? 'contrast' : 'non-contrast';
  }
  const value = meta?.[key];
  return value === undefined || value === '' ? 'unknown' : String(value);
}

/**
 * Group segmentation records by a metadata field and aggregate mean metrics.
 *
 * Only records with `task === 'segmentation'` and a `segmentation` array are
 * considered. Groups are returned sorted by bucket label ascending; each mean
 * ignores NaN and is NaN when no finite values contribute.
 */
export function subgroupSegmentation(
  records: BenchmarkRecord[],
  key: SubgroupKey,
): Subgroup[] {
  const groups = new Map<string, BenchmarkRecord[]>();
  for (const rec of records) {
    if (rec.task !== 'segmentation' || !rec.segmentation) continue;
    const bucket = bucketOf(rec, key);
    const arr = groups.get(bucket) ?? [];
    arr.push(rec);
    groups.set(bucket, arr);
  }

  const out: Subgroup[] = [];
  for (const [bucket, recs] of groups) {
    const dice = recs.map((r) => mean(r.segmentation!.map((s) => s.dice)));
    const iou = recs.map((r) => mean(r.segmentation!.map((s) => s.iou)));
    const hd95 = recs.map((r) => mean(r.segmentation!.map((s) => s.hd95Mm)));
    out.push({
      key: bucket,
      count: recs.length,
      meanDice: mean(dice),
      meanIou: mean(iou),
      meanHd95Mm: mean(hd95),
      meanInferMs: mean(recs.map((r) => r.runtime.inferMs)),
    });
  }
  out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return out;
}

// --- Per model, then per subgroup ---------------------------------------------

/** Per-case metric a subgroup table can show. */
export type SubgroupMetric = 'dice' | 'iou' | 'hd95Mm' | 'assdMm';

/** One cell: a model's mean over the distinct cases of one subgroup, with a CI. */
export interface SubgroupCell {
  key: string;
  /** Distinct cases with a finite value. */
  n: number;
  mean: number;
  /** (1 − α) CI of the mean; NaN when n < 2. Clipped to [0, 1] for Dice and IoU. */
  ciLow: number;
  ciHigh: number;
  ciMethod: string;
}

export interface ModelSubgroups {
  /** Model key `name@version`. */
  model: string;
  rows: SubgroupCell[];
}

const byKey = <T>(a: [string, T], b: [string, T]) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);

/**
 * Subgroup metrics grouped by model first, then by the metadata field, so
 * models are never pooled into one mean. Each case counts once per model: the
 * metric is macro-averaged over the record's labels (NaN labels ignored), and a
 * later record for the same model and case replaces an earlier one. The CI is
 * the Student-t interval mean ± t_{1−α/2, n−1}·s/√n over cases.
 */
export function subgroupByModel(
  records: readonly BenchmarkRecord[],
  key: SubgroupKey,
  metric: SubgroupMetric = 'dice',
  opts: { alpha?: number; caseKey?: CasePairing } = {},
): ModelSubgroups[] {
  const alpha = opts.alpha ?? 0.05;
  // Cases keyed as the paired tests key them: siteA's and siteB's case001 are two.
  const keyOf = opts.caseKey ?? casePairing(records);
  const byModel = new Map<string, Map<string, { bucket: string; value: number }>>();
  for (const rec of records) {
    if (rec.task !== 'segmentation' || !rec.segmentation?.length) continue;
    const model = `${rec.model.name}@${rec.model.version}`;
    if (!byModel.has(model)) byModel.set(model, new Map());
    byModel.get(model)!.set(keyOf(rec, rec.case.caseId), {
      bucket: bucketOf(rec, key),
      value: mean(rec.segmentation.map((s) => s[metric])),
    });
  }
  const bounded = metric === 'dice' || metric === 'iou';
  const level = Number(((1 - alpha) * 100).toFixed(2));
  const ciMethod = `Student t interval over cases (${level}%)${bounded ? ', clipped to [0, 1]' : ''}`;
  const out: ModelSubgroups[] = [];
  for (const [model, cases] of [...byModel].sort(byKey)) {
    const buckets = new Map<string, number[]>();
    for (const { bucket, value } of cases.values()) {
      if (!Number.isFinite(value)) continue;
      pushTo(buckets, bucket, value);
    }
    const rows: SubgroupCell[] = [...buckets].sort(byKey).map(([bucket, vals]) => {
      const n = vals.length;
      const m = vals.reduce((s, v) => s + v, 0) / n;
      let lo = NaN;
      let hi = NaN;
      if (n >= 2) {
        const sd = Math.sqrt(vals.reduce((s, v) => s + (v - m) ** 2, 0) / (n - 1));
        const half = studentTQuantile(1 - alpha / 2, n - 1) * (sd / Math.sqrt(n));
        lo = bounded ? Math.max(0, m - half) : m - half;
        hi = bounded ? Math.min(1, m + half) : m + half;
      }
      return { key: bucket, n, mean: m, ciLow: lo, ciHigh: hi, ciMethod };
    });
    out.push({ model, rows });
  }
  return out;
}
