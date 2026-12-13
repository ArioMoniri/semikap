/**
 * Shape benchmark records for multi-model (same dataset) and cross-dataset
 * (same model, different sources) statistics. Ported from the released line
 * (v0.16.2, matrix and cross-dataset parts only).
 *
 * Two rules follow the current app, not the released line:
 *  - One value per model and case: a later record for the same model and case
 *    replaces an earlier one, as in the paired comparison
 *    (../eval/compare-records metricMapsByModel) and the subgroup analysis. The
 *    store itself keeps every record (./store withUniqueIds).
 *  - A value that is not a number (HD95 or ASSD when exactly one mask is empty,
 *    a measure that was not computed) is missing: the case is left out of that
 *    measure's matrix for every model, as the paired comparison leaves it out.
 *    The released line scored it as the worst value observed instead; that
 *    policy waits for an owner decision and is not ported. How many cases each
 *    model lost this way is reported (`missing`).
 * Models are keyed as the paired comparison keys them (recordModelKey).
 */

import type { BenchmarkRecord } from './types';
import type { SegMetrics } from '../metrics/segmentation';
import { mannWhitneyU, type PMethod } from '../stats/multi-model';
import { recordModelKey } from '../eval/compare-records';

/**
 * A headless runner names datasets by folder (hcc_tace_seg); the catalogue uses
 * ids (hcc-tace-seg). Normalise so records from both merge.
 */
const DATASET_ALIASES: Record<string, string> = {
  hcc_tace_seg: 'hcc-tace-seg',
  msd_task03_liver: 'msd-task03-liver',
  colorectal_liver_metastases: 'crlm',
};
export function canonicalDatasetId(name: string): string {
  return DATASET_ALIASES[name] ?? name;
}

/** Post-processing steps a record may name (../metrics/postprocess); anything else is shown as "other". */
const KNOWN_POSTPROCESS = new Set(['fov', 'lcc']);

/** The recorded post-processing as written into keys and tables: known step names only. */
export function postprocessLabel(r: Pick<BenchmarkRecord, 'postprocess'>): string {
  return (r.postprocess ?? []).map((op) => (KNOWN_POSTPROCESS.has(op) ? op : 'other')).join('+');
}

/**
 * Dataset key used for grouping: canonical dataset id plus the recorded
 * post-processing ("hcc-tace-seg [fov+lcc]"), so raw and post-processed scores
 * of the same cases are never pooled or ranked together.
 */
export function datasetKey(r: Pick<BenchmarkRecord, 'datasetName' | 'postprocess'>): string {
  const base = canonicalDatasetId(r.datasetName);
  const post = postprocessLabel(r);
  return post ? `${base} [${post}]` : base;
}

/**
 * Dataset pairs for across-dataset comparisons: two keys pair only when their
 * base datasets differ and their post-processing is the same, so a dataset is
 * never compared with its own post-processed variant (those are the same cases,
 * not independent groups). No pair when none qualifies. (v0.16.2 fell back to
 * the first two keys, which could be a dataset and its own variant.)
 */
export function crossDatasetPairs(datasets: readonly string[]): [string, string][] {
  const post = (d: string) => / \[([^\]]*)\]$/.exec(d)?.[1] ?? '';
  const pairs: [string, string][] = [];
  for (let a = 0; a < datasets.length; a++)
    for (let b = a + 1; b < datasets.length; b++) {
      const [x, y] = [datasets[a]!, datasets[b]!];
      if (post(x) === post(y) && baseDatasetId(x) !== baseDatasetId(y)) pairs.push([x, y]);
    }
  return pairs;
}

/** Dataset id of a dataset key (strips the post-processing suffix). */
export function baseDatasetId(key: string): string {
  return canonicalDatasetId(key.replace(/ \[[^\]]*\]$/, ''));
}

export type SegMetricKey =
  | 'dice'
  | 'iou'
  | 'hd95Mm'
  | 'assdMm'
  | 'volumetricSimilarity'
  | 'precision'
  | 'recall'
  | 'nsd2Mm'
  | 'nsd5Mm';
const LOWER_IS_BETTER = new Set<SegMetricKey>(['hd95Mm', 'assdMm']);

/** The metric of one label of a record: a number (possibly NaN), or undefined when the record has no such label or field. */
function metricOf(r: BenchmarkRecord, label: number, metric: SegMetricKey): number | undefined {
  const m = r.segmentation?.find((s: SegMetrics) => s.label === label);
  if (!m) return undefined;
  const v = m[metric];
  return typeof v === 'number' ? v : undefined;
}

/**
 * One value per (group, case, model) in record order: a later record replaces
 * an earlier one (the current app's rule for re-runs).
 */
function latestValues(
  records: readonly BenchmarkRecord[],
  group: (r: BenchmarkRecord) => string,
  label: number,
  metric: SegMetricKey
): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const r of records) {
    const v = metricOf(r, label, metric);
    if (v === undefined) continue;
    const key = group(r);
    let m = out.get(key);
    if (!m) out.set(key, (m = new Map()));
    m.set(r.case.caseId, v);
  }
  return out;
}

export interface MatrixQuery {
  dataset?: string;
  label: number;
  metric: SegMetricKey;
}

export interface ScoreMatrix {
  datasets: string[];
  models: string[];
  cases: string[];
  /** cases × models */
  values: number[][];
  /** Cases left out because some model has no value for them. */
  droppedCases: string[];
  /**
   * Per model: cases it has a record for whose value is not a number (for HD95
   * and ASSD, exactly one mask empty). Those cases are left out for every model.
   */
  missing: number[];
  higherIsBetter: boolean;
}

export function recordsToMatrix(records: readonly BenchmarkRecord[], q: MatrixQuery): ScoreMatrix {
  const seg = records.filter((r) => r.task === 'segmentation');
  const datasets = [...new Set(seg.map(datasetKey))].sort();
  const inDs = q.dataset ? seg.filter((r) => datasetKey(r) === canonicalDatasetId(q.dataset!)) : seg;
  const models = [...new Set(inDs.map(recordModelKey))].sort();
  // Rows are keyed by dataset + case so identical case ids from two sources never merge.
  const caseKey = (r: BenchmarkRecord) => (q.dataset ? r.case.caseId : `${datasetKey(r)}/${r.case.caseId}`);
  const higherIsBetter = !LOWER_IS_BETTER.has(q.metric);
  const byCase = new Map<string, Map<string, number>>();
  for (const r of inDs) {
    const v = metricOf(r, q.label, q.metric);
    if (v === undefined) continue;
    const row = byCase.get(caseKey(r)) ?? new Map<string, number>();
    row.set(recordModelKey(r), v);
    byCase.set(caseKey(r), row);
  }
  const cases: string[] = [];
  const values: number[][] = [];
  const droppedCases: string[] = [];
  const missing = models.map(() => 0);
  for (const c of [...byCase.keys()].sort()) {
    const row = byCase.get(c)!;
    models.forEach((m, j) => {
      if (row.has(m) && !Number.isFinite(row.get(m)!)) missing[j]!++;
    });
    if (models.every((m) => Number.isFinite(row.get(m)))) {
      cases.push(c);
      values.push(models.map((m) => row.get(m)!));
    } else droppedCases.push(c);
  }
  return { datasets, models, cases, values, droppedCases, missing, higherIsBetter };
}

export interface CrossDatasetRow {
  model: string;
  n: number[];
  median: number[];
  mean: number[];
  /** Mann-Whitney U between the first two datasets (NaN if either is empty). */
  pValue: number;
  /** How pValue was computed: exact (no ties, small groups) or the normal approximation; null without a test. */
  method: PMethod | null;
  effectSize: number;
}

export function crossDatasetSummary(
  records: readonly BenchmarkRecord[],
  q: { label: number; metric: SegMetricKey; datasets: string[] }
): CrossDatasetRow[] {
  const seg = records.filter((r) => r.task === 'segmentation');
  const models = [...new Set(seg.map(recordModelKey))].sort();
  const groups = latestValues(seg, (r) => JSON.stringify([datasetKey(r), recordModelKey(r)]), q.label, q.metric);
  return models.map((model) => {
    const per = q.datasets.map((ds) =>
      [...(groups.get(JSON.stringify([canonicalDatasetId(ds), model]))?.values() ?? [])].filter(Number.isFinite)
    );
    const med = per.map((xs) => {
      if (!xs.length) return NaN;
      const s = [...xs].sort((a, b) => a - b);
      const m = s.length >> 1;
      return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
    });
    const mean = per.map((xs) => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : NaN));
    const mw = per[0]?.length && per[1]?.length ? mannWhitneyU(per[0], per[1]) : null;
    return {
      model,
      n: per.map((xs) => xs.length),
      median: med,
      mean,
      pValue: mw ? mw.pValue : NaN,
      method: mw ? mw.method : null,
      effectSize: mw ? mw.effectSize : NaN,
    };
  });
}

/**
 * The records of each (dataset key, model), one per case (a later record
 * replaces an earlier one), sorted by key. For tables that pool cases.
 */
export function latestByDatasetModel(records: readonly BenchmarkRecord[]): Map<string, BenchmarkRecord[]> {
  const g = new Map<string, Map<string, BenchmarkRecord>>();
  for (const r of records) {
    if (r.task !== 'segmentation') continue;
    const k = JSON.stringify([datasetKey(r), recordModelKey(r)]);
    let m = g.get(k);
    if (!m) g.set(k, (m = new Map()));
    m.set(r.case.caseId, r);
  }
  return new Map([...g].sort(([a], [b]) => a.localeCompare(b)).map(([k, m]) => [k, [...m.values()]]));
}
