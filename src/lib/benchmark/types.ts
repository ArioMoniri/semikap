/**
 * Benchmark run record — `tamias.benchmark.v1`.
 *
 * One record = one model evaluated on one case. It extends the spirit of the
 * reproducibility bundle (`tamias.repro.v1`): it captures what ran (model
 * name/version/hash), against what (case id + file names + optional hashes),
 * how fast (runtime), and how well (metrics). Like the repro bundle it stores
 * names + hashes only, never image bytes / PHI.
 */

import type { SegMetrics } from '../metrics/segmentation';
import type { LesionDetection } from '../metrics/lesions';
import type { ClassificationMetrics } from '../metrics/classification';
import type { BenchmarkTask, CaseMeta } from '../datasets/manifest';

/**
 * Tasks of foundation-model records (src/lib/foundation/eval/records.ts). They carry a
 * `foundation` block (evaluation kind, metric, per-item value) instead of segmentation
 * or classification metrics, so views that filter on 'segmentation' or 'classification'
 * skip them. Records written before these tasks existed used 'classification' plus the
 * block and stay readable.
 */
export type FoundationTask = 'embedding' | 'world-model' | 'vlm';

/** Per-item score of a foundation-model record. */
export interface FoundationScore {
  kind: string;
  metric: string;
  value: number;
  higherIsBetter: boolean;
}

/**
 * Reproducibility environment capture (Phase 3): what hardware/runtime produced
 * a record, so results can be compared across browsers/devices. No PHI.
 */
export interface ReproEnv {
  provider: string;
  adapterVendor?: string;
  adapterArchitecture?: string;
  wasmThreads?: number;
  crossOriginIsolated?: boolean;
  userAgent?: string;
  appVersion: string;
  /*
   * Hardware and runner fields, added with the multi-model report (ported from
   * v0.16.2). The app records cores, memory and the operating system at the
   * coarseness the runtime log already keeps (./runtime-log); the CPU model and
   * onnxruntime version come only from records written by a headless runner.
   */
  /** Where the run happened: browser, desktop app, or a headless runner. */
  runner?: 'browser' | 'desktop' | 'headless';
  /** Logical CPU cores visible to the runtime (navigator.hardwareConcurrency). */
  cpuCores?: number;
  /** CPU model string (headless runner only; browsers do not expose it). */
  cpuModel?: string;
  /** Device memory in GB (navigator.deviceMemory, coarse and capped by the browser). */
  memoryGb?: number;
  /** Operating system family (macOS, Windows, Linux…), as the runtime log reports it. */
  os?: string;
  /** onnxruntime package and version, e.g. "onnxruntime-node 1.22.0" (headless runner). */
  ortVersion?: string;
}

export interface BenchmarkModelRef {
  name: string;
  version: string;
  /** SHA-256 of the .onnx bytes. */
  sha256: string;
}

export interface BenchmarkCaseRef {
  caseId: string;
  imageName: string;
  /** SHA-256 of the input bytes, when computed. */
  imageSha256?: string;
  /** Reference/ground-truth file name (segmentation). */
  referenceName?: string;
  /**
   * Pseudonymous key of the case (`caseKey`: HMAC of its series UID, image
   * hash or name under the profile's salt), used to match it with readers.
   */
  caseKey?: string;
  /**
   * Version of the reader that read the reference (Score cases, issue #188;
   * lib/benchmark/reference-reader.ts). Absent on older records: one scored
   * against a DICOM file then may have read a DICOM-SEG before the #174 fix.
   */
  referenceReader?: number;
  /** Fingerprint of a consensus reference (tamias.consensus.v1), when the reference is one. */
  referenceFingerprint?: string;
  /** Pseudonymous patient id, when several cases (lesions, images) share a patient. */
  patientId?: string;
  /** DICOM/exam metadata for subgroup + completeness analysis (Phase 2-3). */
  meta?: CaseMeta;
  /**
   * Result indicator + AI result value (Assess-AI concordance, Phase 2):
   * the code the result pertains to (e.g. "ICH") and the AI's output value.
   */
  resultIndicator?: string;
  aiResult?: string;
  /** Reference/report value for the same indicator (for concordance). */
  referenceResult?: string;
}

/** One case of a stored classification run. */
export interface ClassificationCase {
  caseId: string;
  label: number;
  score: number;
  patientId?: string;
}

export interface BenchmarkRuntime {
  /** Resolved execution provider (webgpu | webnn | wasm). */
  provider: string;
  /** Model load time in ms, when measured. */
  loadMs?: number;
  /** Inference wall-clock in ms. */
  inferMs: number;
  /** Metric computation time in ms, when measured. */
  metricMs?: number;
  /** Stage times of the model run, when measured (see ./runtime-log). */
  readMs?: number;
  preprocessMs?: number;
  postprocessMs?: number;
  renderMs?: number;
  /** End-to-end workflow time in ms. */
  totalMs: number;
}

/** A label mapping as a result keeps it: which model labels filled which list label, by name. */
export interface BenchmarkLabelMapping {
  /** The label list's name. */
  list: string;
  /**
   * One row per label of the list, in the list's order; `from` is empty for a
   * label left empty. `value` is the label's value in the scored mask (the
   * `label` of its segmentation entry); absent on records written before it was kept.
   */
  rows: Array<{ label: string; from: string[]; value?: number }>;
  /** Model labels no row names: not scored. */
  leftOut: string[];
}

export interface BenchmarkRecord {
  schema: 'tamias.benchmark.v1';
  /** Unique record id. */
  id: string;
  /** Owning local profile. */
  profileId: string;
  datasetName: string;
  task: BenchmarkTask | FoundationTask;
  model: BenchmarkModelRef;
  case: BenchmarkCaseRef;
  runtime: BenchmarkRuntime;
  /** Per-label segmentation metrics (task === "segmentation"). */
  segmentation?: SegMetrics[];
  /** Classification metrics (task === "classification"). */
  classification?: ClassificationMetrics;
  /**
   * Per-case labels and scores behind `classification` (one record = one model on a
   * dataset). Optional so older records stay valid.
   */
  classificationCases?: ClassificationCase[];
  /** Foundation-model score (task "embedding" | "world-model" | "vlm"). */
  foundation?: FoundationScore;
  /**
   * The label list segmentation was scored with (lib/labels/stamp.ts): its id,
   * or null for none, and a hash of its labels. Absent on older records and on
   * results the list played no part in.
   */
  labelListId?: string | null;
  labelSchemaHash?: string;
  /**
   * The saved label mapping the model's output was scored under (Evaluate's
   * batch runs and Score cases, lib/labels/mapping.ts): absent when none was
   * applied. Names only.
   */
  labelMapping?: BenchmarkLabelMapping;
  /**
   * Voxels of the case's image that had no value (NaN) and were filled as
   * background before the model ran (#218). Absent when there were none.
   */
  noValueVoxels?: number;
  /** Reproducibility environment (Phase 3). */
  env?: ReproEnv;
  /**
   * The import or batch run this record came from (one id per file imported or
   * per run), so two imports of the same file name stay apart. Added after
   * records were first written; older records carry it in their id
   * (lib/benchmark/result-sets.ts).
   */
  importId?: string;
  /*
   * Fields of the multi-model report (ported from v0.16.2). All optional:
   * records written before they existed read unchanged.
   */
  /**
   * Prediction post-processing applied before scoring, canonical order
   * (e.g. ["fov", "lcc"], ../metrics/postprocess); absent or empty = raw model
   * output. Part of the dataset key in comparisons (./compare) so variants are
   * never mixed.
   */
  postprocess?: string[];
  /**
   * Fraction of reference tumour voxels the model labels as whole liver (liver ∪
   * tumour labels); absent when the reference has no tumour or the record predates it.
   */
  tumourInclusion?: number;
  /** Lesion-wise detection of the tumour structure (models with a tumour class only). */
  lesions?: LesionDetection;
  /**
   * "liver-tumour": `segmentation` holds the liver/tumour groups of
   * ../metrics/label-groups (label 1 = whole liver = liver ∪ tumour, label 2 =
   * tumour), not the model's own label ids. Without it a label is only a number.
   */
  labelGroups?: 'liver-tumour';
  /** Names of the scored labels (label id → name), when the scorer knew them. */
  labelNames?: Record<number, string>;
  createdAt: string;
  appVersion: string;
}

/** Aggregate one model's segmentation records into mean Dice/IoU/HD95/ASSD. */
export interface ModelSummary {
  modelName: string;
  modelVersion: string;
  cases: number;
  meanDice: number;
  meanIou: number;
  meanHd95Mm: number;
  meanAssdMm: number;
  meanInferMs: number;
  /** Cases with a value, per measure: fewer than `cases` when some are missing. */
  casesWith: { dice: number; iou: number; hd95: number; assd: number };
}

const finiteCount = (nums: number[]): number => nums.filter((n) => Number.isFinite(n)).length;

function mean(nums: number[]): number {
  const valid = nums.filter((n) => Number.isFinite(n));
  return valid.length === 0 ? NaN : valid.reduce((s, v) => s + v, 0) / valid.length;
}

/**
 * Summarize a set of segmentation records grouped by model (name+version).
 * Macro-averages each record's per-label Dice/IoU first, then across cases.
 */
export function summarizeSegmentation(records: BenchmarkRecord[]): ModelSummary[] {
  const groups = new Map<string, BenchmarkRecord[]>();
  for (const r of records) {
    if (r.task !== 'segmentation' || !r.segmentation) continue;
    const key = `${r.model.name}@@${r.model.version}`;
    const arr = groups.get(key) ?? [];
    arr.push(r);
    groups.set(key, arr);
  }
  const out: ModelSummary[] = [];
  for (const [, recs] of groups) {
    const perCaseDice = recs.map((r) => mean(r.segmentation!.map((s) => s.dice)));
    const perCaseIou = recs.map((r) => mean(r.segmentation!.map((s) => s.iou)));
    const perCaseHd95 = recs.map((r) => mean(r.segmentation!.map((s) => s.hd95Mm)));
    const perCaseAssd = recs.map((r) => mean(r.segmentation!.map((s) => s.assdMm)));
    out.push({
      modelName: recs[0]!.model.name,
      modelVersion: recs[0]!.model.version,
      cases: recs.length,
      meanDice: mean(perCaseDice),
      meanIou: mean(perCaseIou),
      meanHd95Mm: mean(perCaseHd95),
      meanAssdMm: mean(perCaseAssd),
      meanInferMs: mean(recs.map((r) => r.runtime.inferMs)),
      casesWith: {
        dice: finiteCount(perCaseDice),
        iou: finiteCount(perCaseIou),
        hd95: finiteCount(perCaseHd95),
        assd: finiteCount(perCaseAssd),
      },
    });
  }
  // Best Dice first.
  out.sort((a, b) => (b.meanDice || 0) - (a.meanDice || 0));
  return out;
}
