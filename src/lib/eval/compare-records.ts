/**
 * Bridge from stored benchmark records to the paired comparisons in ../stats/paired-t
 * and ./decision.
 *
 *  - Per-model, per-case metric maps. One value per (model, case): the mean of the
 *    metric over the record's labels. If any label has no finite value (for example
 *    HD95 when a structure was missed entirely) the case value is NaN, so the
 *    comparison reports it as a missing value rather than averaging it away. A later
 *    record for the same model and case replaces an earlier one (re-runs supersede).
 *  - Patient ids per case, for the patient-level bootstrap.
 *  - Stored classification runs (one record = one model on a dataset, with per-case
 *    label and score) and their pairing by case id.
 */

import { classificationMetrics } from '../metrics/classification';
import type { BenchmarkRecord, ClassificationCase } from '../benchmark/types';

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

/**
 * Per-record metric value (label-averaged for segmentation). undefined when the record
 * has no such metric at all; NaN when some label's value is missing.
 */
export function recordMetric(r: BenchmarkRecord, m: CompareMetric): number | undefined {
  if (m === 'auroc') {
    const v = r.classification?.auroc;
    return v !== undefined && Number.isFinite(v) ? v : undefined;
  }
  const seg = r.segmentation;
  if (!seg || seg.length === 0) return undefined;
  const vals = seg.map((s) => (m === 'dice' ? s.dice : m === 'iou' ? s.iou : m === 'hd95' ? s.hd95Mm : s.assdMm));
  if (vals.some((v) => !Number.isFinite(v))) return NaN;
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

/**
 * model key → (case id → metric value), in record order. Models with no finite value
 * for this metric (e.g. HD95 was never computed or imported) are left out.
 */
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
  for (const [k, m] of out) if (![...m.values()].some(Number.isFinite)) out.delete(k);
  return out;
}

/** Lookup case id → patient id from the records that carry one. */
export function patientOfCase(records: readonly BenchmarkRecord[]): (caseId: string) => string | undefined {
  const m = new Map<string, string>();
  for (const r of records) {
    if (r.case.patientId) m.set(r.case.caseId, r.case.patientId);
    for (const c of r.classificationCases ?? []) if (c.patientId) m.set(c.caseId, c.patientId);
  }
  return (caseId) => m.get(caseId);
}

// --- Stored classification runs -----------------------------------------------

export interface ClassificationRunInput {
  profileId: string;
  appVersion: string;
  modelName: string;
  /** Default "run". */
  modelVersion?: string;
  datasetName: string;
  cases: ClassificationCase[];
  /** Decision threshold for the threshold metrics (default 0.5). */
  threshold?: number;
  id: string;
  createdAt: string;
}

/** One classification record: aggregate metrics plus the per-case labels and scores. */
export function classificationRunRecord(input: ClassificationRunInput): BenchmarkRecord {
  if (input.cases.length === 0) throw new Error('A classification run needs at least one case.');
  const ids = new Set<string>();
  for (const c of input.cases) {
    if (ids.has(c.caseId)) throw new Error(`Case ${c.caseId} appears twice in this run.`);
    ids.add(c.caseId);
  }
  const labels = input.cases.map((c) => c.label);
  const scores = input.cases.map((c) => c.score);
  return {
    schema: 'tamias.benchmark.v1',
    id: input.id,
    profileId: input.profileId,
    datasetName: input.datasetName,
    task: 'classification',
    model: { name: input.modelName, version: input.modelVersion ?? 'run', sha256: '' },
    case: { caseId: input.datasetName, imageName: input.datasetName },
    runtime: { provider: 'imported', inferMs: NaN, totalMs: NaN },
    classification: classificationMetrics(labels, scores, input.threshold ?? 0.5),
    classificationCases: input.cases.map((c) => ({ ...c })),
    createdAt: input.createdAt,
    appVersion: input.appVersion,
  };
}

/** Model keys of stored runs that carry per-case scores. */
export function classificationRunModels(records: readonly BenchmarkRecord[]): string[] {
  return [...new Set(records.filter((r) => r.classificationCases?.length).map(recordModelKey))].sort();
}

export interface PairedClassification {
  caseIds: string[];
  labels: number[];
  scoresA: number[];
  scoresB: number[];
  /** Patient id per paired case, when every paired case has one. */
  patients?: string[];
  onlyA: string[];
  onlyB: string[];
}

function casesOf(records: readonly BenchmarkRecord[], model: string): Map<string, ClassificationCase> {
  const out = new Map<string, ClassificationCase>();
  for (const r of records) {
    if (recordModelKey(r) !== model || !r.classificationCases) continue;
    for (const c of r.classificationCases) out.set(c.caseId, c);
  }
  if (out.size === 0) throw new Error(`Model ${model} has no per-case scores stored.`);
  return out;
}

/** Pair the per-case scores of two stored classification runs by case id. */
export function pairClassificationRuns(
  records: readonly BenchmarkRecord[],
  modelA: string,
  modelB: string,
): PairedClassification {
  const a = casesOf(records, modelA);
  const b = casesOf(records, modelB);
  const out: PairedClassification = { caseIds: [], labels: [], scoresA: [], scoresB: [], onlyA: [], onlyB: [] };
  const patients: (string | undefined)[] = [];
  for (const [id, ca] of a) {
    const cb = b.get(id);
    if (!cb) {
      out.onlyA.push(id);
      continue;
    }
    if (ca.label !== cb.label) {
      throw new Error(`Case ${id} has label ${ca.label} in ${modelA} but ${cb.label} in ${modelB}.`);
    }
    out.caseIds.push(id);
    out.labels.push(ca.label);
    out.scoresA.push(ca.score);
    out.scoresB.push(cb.score);
    patients.push(ca.patientId ?? cb.patientId);
  }
  for (const id of b.keys()) if (!a.has(id)) out.onlyB.push(id);
  if (patients.length > 0 && patients.every((p) => p !== undefined)) out.patients = patients as string[];
  return out;
}
