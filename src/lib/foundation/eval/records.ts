/**
 * Foundation-model results as `tamias.benchmark.v1` records.
 *
 * One record per (model, item), so per-case paired statistics from src/lib/stats apply
 * unchanged. `task` is "embedding", "vlm" (VQA, CHAIR, POPE) or "world-model" by evaluation kind, and the
 * record carries a `foundation` block with the kind, metric and value. Segmentation and
 * classification views filter on their own task and skip these records. Records from
 * before the explicit tasks ("classification" plus the block) are still recognised.
 */

import type { BenchmarkRecord, FoundationTask } from '../../benchmark/types';
import { bootstrapDiffCI, mcNemarTest, type McNemarResult } from '../../stats/paired-tests';

export type FoundationEvalKind =
  | 'knn'
  | 'linear-probe'
  | 'retrieval'
  | 'closed-vqa'
  | 'open-vqa'
  | 'chair'
  | 'pope'
  | 'latent-prediction';

export interface FoundationModelRef {
  name: string;
  version: string;
  /**
   * SHA-256 of the model file (ORT), or for Transformers.js models a fingerprint: the
   * SHA-256 of each file's first and last MiB plus its size (see `hashKind`).
   */
  sha256: string;
  hashKind?: 'sha256' | 'fingerprint';
  /** Embedding pooling actually used, e.g. "cls (model has no pooler output)". */
  pooling?: string;
  runtime: 'ort' | 'transformers.js';
  dtype?: string;
  provider: string;
}

export interface FoundationItemValue {
  itemId: string;
  imageName: string;
  value: number;
  /** Wall time for this item, ms, when measured per item (VLM answers). */
  ms?: number;
}

export interface FoundationRun {
  model: FoundationModelRef;
  kind: FoundationEvalKind;
  /** Per-item metric name, e.g. "correct", "AP", "EM", "token-F1", "L1". */
  metric: string;
  higherIsBetter: boolean;
  datasetName: string;
  items: FoundationItemValue[];
  /** Total model time for the run, ms; split evenly over items without their own `ms`. */
  inferMs: number;
}

export interface FoundationRecordBlock {
  kind: FoundationEvalKind;
  metric: string;
  value: number;
  higherIsBetter: boolean;
  runtime: FoundationModelRef['runtime'];
  dtype?: string;
  pooling?: string;
  hashKind?: FoundationModelRef['hashKind'];
}

const TASK_OF: Record<FoundationEvalKind, FoundationTask> = {
  knn: 'embedding',
  'linear-probe': 'embedding',
  retrieval: 'embedding',
  'closed-vqa': 'vlm',
  'open-vqa': 'vlm',
  chair: 'vlm',
  pope: 'vlm',
  'latent-prediction': 'world-model',
};

export type FoundationBenchmarkRecord = BenchmarkRecord & { foundation: FoundationRecordBlock };

export interface RecordContext {
  profileId: string;
  appVersion: string;
  createdAt?: string;
}

export function toBenchmarkRecords(run: FoundationRun, ctx: RecordContext): FoundationBenchmarkRecord[] {
  const createdAt = ctx.createdAt ?? new Date().toISOString();
  const perItemMs = run.items.length > 0 ? run.inferMs / run.items.length : 0;
  return run.items.map((it, i) => {
    const block: FoundationRecordBlock = {
      kind: run.kind,
      metric: run.metric,
      value: it.value,
      higherIsBetter: run.higherIsBetter,
      runtime: run.model.runtime,
    };
    if (run.model.dtype) block.dtype = run.model.dtype;
    if (run.model.pooling) block.pooling = run.model.pooling;
    if (run.model.hashKind) block.hashKind = run.model.hashKind;
    const ms = it.ms ?? perItemMs;
    return {
      schema: 'tamias.benchmark.v1',
      id: `fm-${run.model.sha256.slice(0, 12)}-${run.kind}-${createdAt}-${i}`,
      profileId: ctx.profileId,
      datasetName: run.datasetName,
      task: TASK_OF[run.kind],
      model: { name: run.model.name, version: run.model.version, sha256: run.model.sha256 },
      case: { caseId: it.itemId, imageName: it.imageName },
      runtime: { provider: run.model.provider, inferMs: ms, totalMs: ms },
      createdAt,
      appVersion: ctx.appVersion,
      foundation: block,
    };
  });
}

export function isFoundationRecord(r: BenchmarkRecord): r is FoundationBenchmarkRecord {
  const f = (r as Partial<FoundationBenchmarkRecord>).foundation;
  return typeof f === 'object' && f !== null && typeof f.kind === 'string' && typeof f.value === 'number';
}

/** model key ("name@version") → (item id → value), for one evaluation kind and metric. */
export function foundationMetricMaps(
  records: readonly BenchmarkRecord[],
  kind: FoundationEvalKind,
  metric: string,
): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const r of records) {
    if (!isFoundationRecord(r) || r.foundation.kind !== kind || r.foundation.metric !== metric) continue;
    const key = `${r.model.name}@${r.model.version}`;
    if (!out.has(key)) out.set(key, new Map());
    out.get(key)!.set(r.case.caseId, r.foundation.value);
  }
  return out;
}

export interface PairedRunComparison {
  modelA: string;
  modelB: string;
  /** Items present in both runs. */
  n: number;
  meanA: number;
  meanB: number;
  /** meanA − meanB. */
  diff: number;
  ciLow: number;
  ciHigh: number;
  pValue: number;
  test: 'McNemar (exact)' | 'McNemar (chi-squared)' | 'paired bootstrap';
  mcnemar?: McNemarResult;
}

export function comparePairedRuns(a: FoundationRun, b: FoundationRun, opts: { seed?: number } = {}): PairedRunComparison {
  const bMap = new Map(b.items.map((it) => [it.itemId, it.value]));
  const va: number[] = [];
  const vb: number[] = [];
  for (const it of a.items) {
    const other = bMap.get(it.itemId);
    if (other === undefined || !Number.isFinite(other) || !Number.isFinite(it.value)) continue;
    va.push(it.value);
    vb.push(other);
  }
  if (va.length === 0) throw new Error('The two runs share no items; run both models on the same image set.');
  const mean = (xs: number[]) => xs.reduce((s, v) => s + v, 0) / xs.length;
  const diffs = va.map((v, i) => v - vb[i]!);
  const binary = [...va, ...vb].every((v) => v === 0 || v === 1);
  const boot = diffs.length >= 2 ? bootstrapDiffCI(diffs, 0.05, { seed: opts.seed ?? 20261207 }) : null;
  const out: PairedRunComparison = {
    modelA: `${a.model.name}@${a.model.version}`,
    modelB: `${b.model.name}@${b.model.version}`,
    n: va.length,
    meanA: mean(va),
    meanB: mean(vb),
    diff: mean(diffs),
    ciLow: boot?.ciLow ?? NaN,
    ciHigh: boot?.ciHigh ?? NaN,
    pValue: boot?.pValue ?? NaN,
    test: 'paired bootstrap',
  };
  if (binary) {
    const m = mcNemarTest(va, vb);
    out.mcnemar = m;
    out.pValue = m.pValue;
    out.test = m.method === 'exact' ? 'McNemar (exact)' : 'McNemar (chi-squared)';
  }
  return out;
}
