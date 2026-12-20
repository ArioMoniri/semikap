/**
 * Manuscript tables and a statistical report from tamias.benchmark.v1
 * records. Ported from the released line (v0.16.2) and corrected after the
 * review of PR #196; no screen uses it yet.
 *
 * {@link buildReportFiles} returns { file name: content }: per_case.csv,
 * summary.csv, friedman.csv, nemenyi_pairs.csv,
 * pairwise_<ds>_<structure>_<metric>.csv, cross_dataset_<structure>_<metric>.csv,
 * lesion_detection.csv and volume_agreement.csv (when records carry the data),
 * and REPORT.md with an auto-generated Methods section. {@link reportZip}
 * packs them into one stored ZIP (../export/zip).
 *
 * Structures are named from the records: "whole_liver" / "tumour" only for
 * records scored with the liver/tumour groups (`labelGroups`), otherwise the
 * record's label name, otherwise "label_<n>". v0.16.2 called label 1
 * "whole_liver" and label 2 "tumour" whatever the data was.
 *
 * Privacy: every table is built from the sanitised view of the records
 * (./export-privacy sanitizeForExport), never from the records themselves, so
 * case ids, image and reference file names, dataset names and patient ids
 * do not reach a file or a file name: they appear as salted pseudonyms
 * (case-…, dataset-…) or not at all. Free text the report prints (notes, model
 * names and versions, provider and environment strings, label names) goes
 * through sanitizeFreeText, which masks paths, file names and caret names.
 *
 * Datasets are keyed by datasetKey(), so each post-processing variant
 * ("<dataset> [lcc]") is analysed separately, never pooled. Re-runs and
 * missing values follow the current app (see ./compare).
 */
import type { BenchmarkRecord, ReproEnv } from './types';
import {
  recordsToMatrix,
  crossDatasetSummary,
  crossDatasetPairs,
  datasetKey,
  baseDatasetId,
  canonicalDatasetId,
  latestByDatasetModel,
  postprocessLabel,
  type SegMetricKey,
} from './compare';
import { sanitizeForExport, sanitizeFreeText } from './export-privacy';
import { recordModelKey } from '../eval/compare-records';
import type { SegMetrics } from '../metrics/segmentation';
import { intraclassCorrelation } from '../agreement/icc';
import { wilsonInterval } from './concordance';
import { blandAltman } from '../plots/agreement';
import { friedmanOmnibus, nemenyiCriticalDifference, pairwiseWilcoxonHolm } from '../stats/multi-model';
import { mulberry32 } from '../stats/paired-tests';
import { csvNumber, csvText } from '../plots/export';
import { zipStored } from '../export/zip';
import type { Bytes } from '../../types';
import { minOf } from '../stats/extent';

/** Deterministic percentile bootstrap CI of the median of `d` (mulberry32, fixed seed). */
export function bootstrapMedianCI(d: readonly number[], reps = 2000, seed = 1): [number, number] {
  if (!d.length) return [NaN, NaN];
  const rnd = mulberry32(seed);
  const med = (xs: number[]) => {
    xs.sort((x, y) => x - y);
    const m = xs.length >> 1;
    return xs.length % 2 ? xs[m]! : (xs[m - 1]! + xs[m]!) / 2;
  };
  const stats: number[] = [];
  for (let i = 0; i < reps; i++) stats.push(med(Array.from(d, () => d[Math.floor(rnd() * d.length)]!)));
  stats.sort((x, y) => x - y);
  return [stats[Math.floor(0.025 * (reps - 1))]!, stats[Math.ceil(0.975 * (reps - 1))]!];
}

/** "headless runner, cpu (onnxruntime-node 1.22.0), 4 threads, 4 cores (Intel …), 16 GB, linux …" per distinct environment. */
export function runtimeSummary(records: readonly BenchmarkRecord[]): string {
  const parts = new Map<string, number>();
  for (const r of records) {
    const e = r.env;
    const bits = [
      e?.runner ? `${e.runner}${e.runner === 'headless' ? ' runner' : ''}` : e?.appVersion === 'headless-runner' ? 'headless runner' : undefined,
      e?.ortVersion ? `${r.runtime.provider.replace(/\s*\(.*\)$/, '')} (${e.ortVersion})` : r.runtime.provider,
      e?.wasmThreads ? `${e.wasmThreads} threads` : undefined,
      e?.cpuCores ? `${e.cpuCores} cores${e.cpuModel ? ` (${e.cpuModel})` : ''}` : undefined,
      e?.memoryGb ? `${e.memoryGb} GB RAM` : undefined,
      e?.os,
    ].filter(Boolean);
    const k = bits.join(', ');
    parts.set(k, (parts.get(k) ?? 0) + 1);
  }
  return [...parts].map(([k, n]) => `${k} [${n} record${n === 1 ? '' : 's'}]`).join('; ') || 'not recorded';
}

/**
 * Reference / predicted volume (mL); derived from voxel counts + volumeDiffMl
 * for records predating refVolumeMl/predVolumeMl. Null when it cannot be
 * derived (such an old record with equal voxel counts carries no voxel size);
 * callers count those cases rather than drop them silently.
 */
export function volumesMl(m: SegMetrics): { ref: number; pred: number } | null {
  if (Number.isFinite(m.refVolumeMl) && Number.isFinite(m.predVolumeMl)) return { ref: m.refVolumeMl!, pred: m.predVolumeMl! };
  const dv = m.predVoxels - m.refVoxels;
  if (!dv || !Number.isFinite(m.volumeDiffMl)) return null;
  const voxelMl = m.volumeDiffMl / dv;
  return { ref: m.refVoxels * voxelMl, pred: m.predVoxels * voxelMl };
}

export interface VolumeAgreementRow {
  dataset: string;
  model: string;
  n: number;
  /** Cases with this label but no recorded or derivable volume (left out of n). */
  nWithoutVolume: number;
  meanRefMl: number;
  meanPredMl: number;
  bias: number;
  sdDiff: number;
  loaLow: number;
  loaHigh: number;
  icc: number;
  /** McGraw & Wong (1996) 95% CI of the ICC (NaN when ../agreement/icc reports none). */
  iccLow: number;
  iccHigh: number;
  points: { mean: number; diff: number }[];
}

/** Volume agreement (predicted vs reference, mL; default whole liver = label 1) per dataset × model: Bland–Altman + ICC(A,1). */
export function volumeAgreementRows(records: readonly BenchmarkRecord[], label = 1): VolumeAgreementRow[] {
  const out: VolumeAgreementRow[] = [];
  for (const [k, recs] of latestByDatasetModel(records)) {
    const scored = recs.map((r) => r.segmentation?.find((s) => s.label === label)).filter((m): m is SegMetrics => m !== undefined);
    const pairs = scored.map(volumesMl).filter((v): v is { ref: number; pred: number } => v !== null);
    if (pairs.length < 2) continue;
    const [dataset, model] = JSON.parse(k) as [string, string];
    const ba = blandAltman(pairs);
    const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    out.push({
      dataset,
      model,
      n: pairs.length,
      nWithoutVolume: scored.length - pairs.length,
      meanRefMl: avg(pairs.map((p) => p.ref)),
      meanPredMl: avg(pairs.map((p) => p.pred)),
      bias: ba.bias,
      sdDiff: ba.sdDiff,
      loaLow: ba.loaLow,
      loaHigh: ba.loaHigh,
      // ICC(A,1) = Shrout & Fleiss ICC(2,1): the readers' implementation (../agreement/icc).
      ...iccOf(pairs),
      points: ba.points,
    });
  }
  return out;
}

function iccOf(pairs: readonly { ref: number; pred: number }[]): { icc: number; iccLow: number; iccHigh: number } {
  const e = intraclassCorrelation(pairs.map((p) => [p.ref, p.pred])).icc21;
  return { icc: e.icc, iccLow: e.low, iccHigh: e.high };
}

export interface LesionDetectionRow {
  dataset: string;
  model: string;
  cases: number;
  minVolumeMl: string;
  refLesions: number;
  tp: number;
  fn: number;
  fpComponents: number;
  sensitivity: number;
  ciLow: number;
  ciHigh: number;
  fpPerCase: number;
}

/** Pooled lesion-wise sensitivity (Wilson 95% CI) and FP components per case, per dataset × model. */
export function lesionDetectionRows(records: readonly BenchmarkRecord[]): LesionDetectionRow[] {
  const out: LesionDetectionRow[] = [];
  for (const [k, all] of latestByDatasetModel(records)) {
    const recs = all.filter((r) => r.lesions);
    if (!recs.length) continue;
    const [dataset, model] = JSON.parse(k) as [string, string];
    const sum = (f: (r: BenchmarkRecord) => number) => recs.reduce((a, r) => a + f(r), 0);
    const tp = sum((r) => r.lesions!.tp);
    const fn = sum((r) => r.lesions!.fn);
    const fpComponents = sum((r) => r.lesions!.fpComponents);
    const { low: ciLow, high: ciHigh } = wilsonInterval(tp, tp + fn);
    out.push({
      dataset,
      model,
      cases: recs.length,
      minVolumeMl: [...new Set(recs.map((r) => r.lesions!.minVolumeMl))].join('/'),
      refLesions: tp + fn,
      tp,
      fn,
      fpComponents,
      sensitivity: tp + fn ? tp / (tp + fn) : NaN,
      ciLow,
      ciHigh,
      fpPerCase: fpComponents / recs.length,
    });
  }
  return out;
}

/** What each post-processing step did; the lcc wording names the whole liver only for liver/tumour records. */
function postprocessText(op: string, liver: 'all' | 'none' | 'some'): string {
  if (op === 'fov') return 'predictions zeroed where the input CT lies outside the scanner field of view (raw HU ≤ −1500, i.e. padding)';
  if (op === 'lcc')
    return `largest 3-D connected component (6-connectivity) of the ${
      liver === 'all' ? 'whole-liver prediction' : liver === 'none' ? 'prediction' : 'whole-liver prediction (liver/tumour records) or of the prediction (other records)'
    } kept`;
  return op;
}

/** Sanitised file-name fragment of a dataset key ("hcc [fov+lcc]" → "hcc_fov_lcc_"). */
const fileSafe = (s: string) => s.replace(/[^\w.-]+/g, '_');

export interface ReportOptions {
  /** The profile's salt (`profileSalt(profileId)`): keys the pseudonyms of ./export-privacy. */
  salt: string;
  /**
   * Whether a model was trained on a dataset (dataset id as stored, before
   * pseudonyms). Such models are marked † and Friedman / Nemenyi are repeated on
   * the other models. Without it no model is marked.
   */
  trainedOn?: (modelKey: string, datasetId: string) => boolean;
  /**
   * Notes listed under "Datasets and models" (public dataset and model facts only).
   * Masking covers paths, file names and caret-style names only; a plain-text
   * identifier such as an MRN or "smith_john_19620301" is not detected, so do
   * not put one here.
   */
  methodsNotes?: readonly string[];
}

/**
 * The report files of a set of records. Records are sanitised first
 * (./export-privacy): the tables and file names see pseudonyms only.
 */
export async function buildReportFiles(records: readonly BenchmarkRecord[], opts: ReportOptions): Promise<Record<string, string>> {
  // Normalise dataset aliases before pseudonyms are taken, so "hcc_tace_seg" and "hcc-tace-seg" stay one dataset.
  const canonical = records
    .filter((r) => r.task === 'segmentation')
    .map((r) => ({ ...r, datasetName: canonicalDatasetId(r.datasetName) }));
  const safe = (await sanitizeForExport(canonical, null, { salt: opts.salt })).records.map(sanitizeRecordText);
  const originalDataset = new Map(safe.map((r, i) => [r.datasetName, canonical[i]!.datasetName]));
  const trainedOn = opts.trainedOn;
  const inTraining = trainedOn
    ? (key: string, ds: string) => {
        const base = baseDatasetId(ds);
        return trainedOn(key, originalDataset.get(base) ?? base);
      }
    : () => false;
  return reportFiles(safe, inTraining, (opts.methodsNotes ?? []).map(sanitizeFreeText));
}

/**
 * The runtime and environment strings through sanitizeFreeText (they are only
 * printed). Model names and label names, which the report groups by, are
 * masked where they are written out instead (modelDisplay, structureOf).
 */
function sanitizeRecordText(r: BenchmarkRecord): BenchmarkRecord {
  const t = sanitizeFreeText;
  const out: BenchmarkRecord = { ...r, runtime: { ...r.runtime, provider: t(r.runtime.provider) } };
  if (r.env) out.env = Object.fromEntries(Object.entries(r.env).map(([k, v]) => [k, typeof v === 'string' ? t(v) : v])) as unknown as ReproEnv;
  return out;
}

/**
 * How each model is printed: its key (name@version) and bare name, masked.
 * Models whose masked keys coincide get a stable ordinal, "<path>@1 (1)",
 * "<path>@1 (2)", in the order of their original keys (no hash of a path is
 * printed). A bare name shared by two models is printed as the full key.
 */
function modelDisplay(records: readonly BenchmarkRecord[]): Map<string, { key: string; bare: string }> {
  const models = new Map<string, { name: string; version: string }>();
  for (const r of records) models.set(recordModelKey(r), { name: r.model.name, version: r.model.version });
  const byMasked = new Map<string, string[]>();
  for (const [key, m] of models) {
    const masked = `${sanitizeFreeText(m.name)}@${sanitizeFreeText(m.version)}`;
    byMasked.set(masked, [...(byMasked.get(masked) ?? []), key]);
  }
  const out = new Map<string, { key: string; bare: string }>();
  for (const [masked, keys] of byMasked) {
    keys.sort();
    keys.forEach((key, i) => {
      const n = keys.length > 1 ? ` (${i + 1})` : '';
      out.set(key, { key: `${masked}${n}`, bare: `${sanitizeFreeText(models.get(key)!.name)}${n}` });
    });
  }
  const bareCount = new Map<string, number>();
  for (const v of out.values()) bareCount.set(v.bare, (bareCount.get(v.bare) ?? 0) + 1);
  for (const v of out.values()) if (bareCount.get(v.bare)! > 1) v.bare = v.key;
  return out;
}

/** Pack report files into one stored ZIP (the writer the reproducibility bundle uses). */
export function reportZip(files: Record<string, string>, when?: Date): Bytes {
  const enc = new TextEncoder();
  return zipStored(
    Object.entries(files).map(([name, text]) => ({ name, data: enc.encode(text) })),
    when
  );
}

/** Structure names of records scored with the liver/tumour groups (../metrics/label-groups). */
const GROUP_STRUCTURES: Record<number, string> = { 1: 'whole_liver', 2: 'tumour' };

/** What a record's label stands for. */
interface StructureRef {
  /** Identity: records with the same id are scored, ranked and compared together. */
  id: string;
  /** Printed name before collisions are resolved (masked, file-name-safe). */
  base: string;
  /** The label list it was scored with ("groups" for the liver/tumour groups, "none" without a list). */
  stamp: string;
  /** Whether the label means the same structure in another dataset (named, group, or scored with a list). */
  fixed: boolean;
}

/** The label-list stamp of a record (../labels/stamp): "none" when no list was used or recorded. */
const stampOf = (r: BenchmarkRecord) => (r.labelListId == null ? 'none' : `${r.labelListId}:${r.labelSchemaHash ?? ''}`);

/** A label name as a structure name; empty when masking hit it, so a label never reads as "path" or "name". */
const slugOf = (name: string) => {
  const shown = sanitizeFreeText(name);
  if (/<(?:path|file|name)>/.test(shown)) return '';
  return shown
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}.-]+/gu, '_')
    .replace(/^[_.]+|_+$/g, '');
};

/**
 * The structure a record's label stands for: a liver/tumour group for records
 * with the marker; else, within the record's label list, the label's name
 * (from `labelNames`, or the #187 `labelMapping` row with that value); else
 * the bare label number within the list. Different lists never share an id.
 */
function structureOf(r: BenchmarkRecord, label: number): StructureRef {
  if (r.labelGroups === 'liver-tumour') {
    const g = GROUP_STRUCTURES[label];
    return { id: `groups|${label}`, base: g ?? `label_${label}`, stamp: 'groups', fixed: !!g };
  }
  const stamp = stampOf(r);
  const name = (r.labelNames?.[label] ?? r.labelMapping?.rows.find((x) => x.value === label)?.label)?.trim();
  if (name) return { id: `${stamp}|name:${name.toLowerCase()}`, base: slugOf(name) || `label_${label}`, stamp, fixed: true };
  return { id: `${stamp}|label:${label}`, base: `label_${label}`, stamp, fixed: stamp !== 'none' };
}

/** Printed names of every structure: a base shared by several ids gets _2, _3, … in id order. */
function structureNames(records: readonly BenchmarkRecord[]): { names: Map<string, string>; refs: Map<string, StructureRef>; kept: string[] } {
  const refs = new Map<string, StructureRef>();
  for (const r of records) for (const m of r.segmentation ?? []) {
    const s = structureOf(r, m.label);
    refs.set(s.id, s);
  }
  const byBase = new Map<string, StructureRef[]>();
  for (const s of refs.values()) byBase.set(s.base, [...(byBase.get(s.base) ?? []), s]);
  const names = new Map<string, string>();
  const kept: string[] = [];
  for (const [base, group] of byBase) {
    group.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const shown = group.map((_, i) => (i ? `${base}_${i + 1}` : base));
    group.forEach((s, i) => names.set(s.id, shown[i]!));
    if (group.length > 1) {
      const lists = new Set(group.map((s) => s.stamp)).size > 1;
      const list = shown.length === 2 ? shown.join(' and ') : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
      kept.push(`${list} are kept apart: ${lists ? 'they were scored with different label lists (or without one)' : 'their label names differ'}.`);
    }
  }
  return { names, refs, kept };
}

/** The records that score structure `id`, each reduced to that one entry (as label 1), so a matrix never mixes structures. */
export function projectStructure(records: readonly BenchmarkRecord[], id: string): BenchmarkRecord[] {
  const out: BenchmarkRecord[] = [];
  for (const r of records) {
    const m = r.segmentation?.find((x) => structureOf(r, x.label).id === id);
    if (m) out.push({ ...r, segmentation: [{ ...m, label: 1 }] });
  }
  return out;
}

const STRUCTURE_ORDER = ['whole_liver', 'tumour'];
const byStructure = (a: string, b: string) => {
  const ia = STRUCTURE_ORDER.indexOf(a);
  const ib = STRUCTURE_ORDER.indexOf(b);
  return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
};

/**
 * The structures the records score, named and ordered as the report names
 * them (masked, file-name-safe; whole liver and tumour first), with whether
 * a structure means the same thing in every dataset. Pick one and pass its id
 * to {@link projectStructure}.
 */
export function structureChoices(records: readonly BenchmarkRecord[]): { id: string; name: string; fixed: boolean }[] {
  const seg = records.filter((r) => r.task === 'segmentation');
  const { names, refs } = structureNames(seg);
  return [...names].map(([id, name]) => ({ id, name, fixed: refs.get(id)!.fixed })).sort((a, b) => byStructure(a.name, b.name));
}

/** 3 significant figures, trailing zeros dropped (0.0496, 0.05, 0.0167). */
const sig3 = (v: number) => String(Number(v.toPrecision(3)));
/** A p-value in a table cell. */
const pCell = (p: number) => (!Number.isFinite(p) ? '—' : p < 0.001 ? '<0.001' : sig3(p));
/** A p-value in prose: "p < 0.001" or "p = 0.0496" (never "p = <0.001"). */
const pText = (p: number) => (!Number.isFinite(p) ? 'p = —' : p < 0.001 ? 'p < 0.001' : `p = ${sig3(p)}`);
/** A model key without its trailing "@version" (a name may itself contain "@"). */
const bareModel = (key: string) => key.replace(/@[^@]*$/, '');
/** Text for a Markdown table cell or line: "|" escaped, "—" when empty. */
const mdText = (t: string) => t.replace(/\|/g, '\\|') || '—';

function reportFiles(
  records: readonly BenchmarkRecord[],
  inTraining: (modelKey: string, datasetKey: string) => boolean,
  methodsNotes: readonly string[]
): Record<string, string> {
  const files: Record<string, string> = {};
  const METRICS: SegMetricKey[] = ['dice', 'iou', 'hd95Mm', 'assdMm', 'volumetricSimilarity', 'nsd2Mm', 'nsd5Mm'];
  // Numbers to 6 significant digits; an infinite statistic (an Iman-Davenport F with a zero denominator) as "Inf", which R and pandas read.
  const csv = (rows: (string | number)[][]) =>
    rows
      .map((r) => r.map((v) => (typeof v === 'number' ? (v === Infinity ? 'Inf' : csvNumber(v, 6)) : csvText(v))).join(','))
      .join('\n') + '\n';
  const fmt = (v: number, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : v === Infinity ? '∞' : '—');
  const shown = modelDisplay(records);
  /** A model key as a CSV cell: masked, numbered when masks coincide. */
  const keyOut = (key: string) => shown.get(key)?.key ?? sanitizeFreeText(key);
  /** A model's name in Markdown. */
  const model = (key: string) => mdText(shown.get(key)?.bare ?? bareModel(sanitizeFreeText(key)));
  // The omnibus test that gates Nemenyi: the exact permutation p when it can be enumerated, else Iman-Davenport.
  const omnibus = (values: readonly (readonly number[])[], higherIsBetter: boolean) => {
    const { friedman: fr, imanDavenport: id, exactP, p: gateP, rejects } = friedmanOmnibus(values, higherIsBetter);
    const idText =
      id.statistic === Infinity
        ? `Iman-Davenport F(${id.df1}, ${id.df2}) = ∞, p not estimable (every case ranks the models the same way)`
        : `Iman-Davenport F(${id.df1}, ${id.df2}) = ${fmt(id.statistic, 2)}, ${pText(id.pValue)}`;
    const text = `Friedman χ²(${fr.df}) = ${fr.statistic.toFixed(2)}, ${pText(fr.pValue)}${exactP === null ? '' : `; exact permutation ${pText(exactP)}`}; ${idText}`;
    const gate = exactP !== null ? 'exact permutation p' : 'Iman-Davenport p';
    const notApplied = Number.isNaN(gateP) ? 'Nemenyi post-hoc not applied (no estimable omnibus p)' : `Nemenyi post-hoc not applied (${gate} ≥ 0.05)`;
    return { fr, id, exactP, text, applied: rejects, notApplied };
  };
  const describe = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    const q = (p: number) => {
      const r = p * (s.length - 1);
      const lo = Math.floor(r);
      return s[lo]! + (s[Math.min(lo + 1, s.length - 1)]! - s[lo]!) * (r - lo);
    };
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, xs.length - 1));
    return { n: xs.length, mean, sd, median: q(0.5), q1: q(0.25), q3: q(0.75) };
  };
  // Nemenyi pairs (mean ranks, lower = better) whose difference exceeds the CD.
  const nemenyiPairs = <T extends { rank: number }>(rows: readonly T[], cd: number) => {
    const out: { better: T; worse: T }[] = [];
    const sorted = [...rows].sort((a, b) => a.rank - b.rank);
    for (let a = 0; a < sorted.length; a++)
      for (let b = a + 1; b < sorted.length; b++) if (sorted[b]!.rank - sorted[a]!.rank > cd) out.push({ better: sorted[a]!, worse: sorted[b]! });
    return out;
  };
  const smallN = (n: number, k: number) =>
    (n > 10 && k > 5 ? '' : ` With N = ${n} cases and k = ${k} models the χ² approximation is rough (Demšar 2006 asks for N > 10 and k > 5); both tests are approximate here.`) +
    (k === 2 ? ' With two models the Friedman test is a sign test with a rough approximation; read the paired Wilcoxon test.' : '');

  const { names: structureName, refs: structureRefs, kept } = structureNames(records);
  const structures = [...structureName].map(([id, name]) => ({ id, name, fixed: structureRefs.get(id)!.fixed })).sort((a, b) => byStructure(a.name, b.name));
  const nameOf = (r: BenchmarkRecord, label: number) => structureName.get(structureOf(r, label).id)!;
  const lists = new Set(records.filter((r) => r.labelGroups !== 'liver-tumour').map(stampOf));
  const notAcross: string[] = [];
  const anyGroups = records.some((r) => r.labelGroups === 'liver-tumour');

  // per-case
  const perCase: (string | number)[][] = [
    ['dataset', 'case', 'model', 'model_sha256', 'structure', ...METRICS, 'ref_ml', 'pred_ml', 'postprocess', 'infer_s'],
  ];
  for (const r of records)
    for (const m of r.segmentation ?? []) {
      const vol = volumesMl(m);
      perCase.push([
        datasetKey(r),
        r.case.caseId,
        keyOut(recordModelKey(r)),
        sanitizeFreeText(r.model.sha256),
        nameOf(r, m.label),
        ...METRICS.map((k) => m[k] ?? NaN),
        vol?.ref ?? NaN,
        vol?.pred ?? NaN,
        postprocessLabel(r) || 'none',
        r.runtime.inferMs / 1000,
      ]);
    }
  files['per_case.csv'] = csv(perCase);

  const datasets = [...new Set(records.map(datasetKey))].sort();
  // Models evaluated on their own training data are flagged (†): optimistic, not an external test.
  let anyDagger = false;
  let anyCross = false;
  const md: string[] = [
    '# TAMIAS benchmark — statistical report',
    '',
    `Records: ${records.length}. Datasets: ${datasets.join(', ')}. Structures: ${structures.map((s) => s.name).join(', ') || 'none'}.`,
    '',
    ...(lists.size > 1 ? [`Records were scored with ${lists.size} different label lists (or without one); structures are compared only within one list.`, ''] : []),
    ...(kept.length ? [kept.join(' '), ''] : []),
  ];
  const summary: (string | number)[][] = [
    [
      'dataset',
      'structure',
      'metric',
      'model',
      'n',
      'mean',
      'sd',
      'median',
      'q1',
      'q3',
      'mean_rank',
      'missing',
      'median_paired_diff_vs_top',
      'ci95_lo',
      'ci95_hi',
      'trained_on_this_dataset',
    ],
  ];
  const friedman: (string | number)[][] = [
    [
      'dataset',
      'structure',
      'metric',
      'k_models',
      'n_cases',
      'chi2',
      'df',
      'p',
      'iman_davenport_f',
      'id_df1',
      'id_df2',
      'id_p',
      'nemenyi_cd',
      'nemenyi_applied',
      'nemenyi_sig_pairs',
      'min_pairwise_p',
      'holm_first_threshold',
      'friedman_exact_p',
    ],
  ];
  const nemenyi: (string | number)[][] = [['dataset', 'structure', 'metric', 'better', 'worse', 'rank_better', 'rank_worse', 'rank_diff', 'cd']];

  for (const { id: structureId, name: structure, fixed } of structures) {
    const sRecords = projectStructure(records, structureId);
    const sDatasets = [...new Set(sRecords.map(datasetKey))].sort();
    if (!fixed && new Set(sDatasets.map(baseDatasetId)).size > 1)
      notAcross.push(
        `${structure} is not compared across datasets: its records carry no label names and no label list, so the same label number may stand for a different structure in another dataset.`
      );
    for (const metric of ['dice', 'hd95Mm', 'nsd2Mm', 'nsd5Mm'] as SegMetricKey[]) {
      for (const ds of sDatasets) {
        const m = recordsToMatrix(sRecords, { dataset: ds, label: 1, metric });
        if (m.models.length < 2 || m.cases.length < 2) continue;
        const k = m.models.length;
        const n = m.cases.length;
        // Post-hoc only after the omnibus test rejects (Demšar 2006); a degenerate F never switches it on.
        const om = omnibus(m.values, m.higherIsBetter);
        const { fr, id, applied } = om;
        const cd = k <= 10 ? nemenyiCriticalDifference(k, n) : NaN;
        const short = (name: string) => model(name) + (inTraining(name, ds) ? ' †' : '');
        // Models trained on this dataset (†) inflate the omnibus test and shift everyone's mean ranks:
        // repeat Friedman / Nemenyi on the external models only, over every case THEY share (the †
        // model may cover fewer cases, which would otherwise shrink the external analysis too).
        const nExternal = m.models.filter((name) => !inTraining(name, ds)).length;
        let externalNote = '';
        if (nExternal >= 2 && nExternal < k) {
          const em = recordsToMatrix(
            sRecords.filter((r) => !inTraining(recordModelKey(r), ds)),
            { dataset: ds, label: 1, metric }
          );
          if (em.models.length >= 2 && em.cases.length >= 2) {
            const eom = omnibus(em.values, em.higherIsBetter);
            const { fr: efr, id: eid, applied: eApplied } = eom;
            const ecd = em.models.length <= 10 ? nemenyiCriticalDifference(em.models.length, em.cases.length) : NaN;
            const order = em.models.map((name, i) => ({ name, rank: efr.meanRanks[i]! })).sort((a, b) => a.rank - b.rank);
            const pairs = eApplied && Number.isFinite(ecd) ? nemenyiPairs(order, ecd).length : NaN;
            externalNote = ` External models only (excluding †; ${em.models.length} models × ${em.cases.length} complete cases): ${eom.text}; ${
              eApplied ? `Nemenyi CD = ${fmt(ecd, 2)} → ${Number.isFinite(pairs) ? pairs : 'n/a'} pair(s) differ` : eom.notApplied
            }; best mean rank ${model(order[0]!.name)} (${order[0]!.rank.toFixed(2)}).`;
            friedman.push([ds, structure, `${metric} (external only)`, em.models.length, em.cases.length, efr.statistic, efr.df, efr.pValue, eid.statistic, eid.df1, eid.df2, eid.pValue, ecd, String(eApplied), pairs, NaN, NaN, eom.exactP ?? NaN]);
          }
        }
        const pw = pairwiseWilcoxonHolm(m.values, m.models);
        const minP = minOf(pw.map((p) => p.pRaw));
        const holmFirst = 0.05 / Math.max(1, pw.length);
        const nExact = pw.filter((p) => p.method === 'exact').length;
        const rows = m.models
          .map((name, j) => ({
            name,
            j,
            d: describe(m.values.map((r) => r[j]!)),
            rank: fr.meanRanks[j]!,
            missing: m.missing[j]!,
          }))
          .sort((a, b) => a.rank - b.rank);
        // Paired effect size vs the top-ranked model (median per-case difference, bootstrap 95% CI).
        const top = rows[0]!;
        const eff = new Map(
          rows.map((r) => {
            const d = m.values.map((v) => v[r.j]! - v[top.j]!);
            const s = [...d].sort((a, b) => a - b);
            const h = s.length >> 1;
            const medD = s.length % 2 ? s[h]! : (s[h - 1]! + s[h]!) / 2;
            return [r.name, { med: medD, ci: r.j === top.j ? ([0, 0] as [number, number]) : bootstrapMedianCI(d) }];
          })
        );
        const nemPairs = applied && Number.isFinite(cd) ? nemenyiPairs(rows, cd) : [];
        for (const p of nemPairs)
          nemenyi.push([ds, structure, metric, keyOut(p.better.name), keyOut(p.worse.name), p.better.rank, p.worse.rank, p.worse.rank - p.better.rank, cd]);
        friedman.push([
          ds,
          structure,
          metric,
          k,
          n,
          fr.statistic,
          fr.df,
          fr.pValue,
          id.statistic,
          id.df1,
          id.df2,
          id.pValue,
          cd,
          String(applied),
          applied && Number.isFinite(cd) ? nemPairs.length : NaN,
          minP,
          holmFirst,
          om.exactP ?? NaN,
        ]);
        for (const r of rows)
          summary.push([
            ds,
            structure,
            metric,
            keyOut(r.name),
            r.d.n,
            r.d.mean,
            r.d.sd,
            r.d.median,
            r.d.q1,
            r.d.q3,
            r.rank,
            r.missing,
            eff.get(r.name)!.med,
            eff.get(r.name)!.ci[0],
            eff.get(r.name)!.ci[1],
            String(inTraining(r.name, ds)),
          ]);
        files[`pairwise_${fileSafe(ds)}_${structure}_${metric}.csv`] = csv([
          ['model_a', 'model_b', 'mean_diff_a_minus_b', 'p_raw', 'p_holm', 'significant_0.05', 'method'],
          ...pw.map((p) => [keyOut(p.a), keyOut(p.b), p.meanDiff, p.pRaw, p.pHolm, String(p.significant), p.method]),
        ]);
        if (m.models.some((name) => inTraining(name, ds))) anyDagger = true;
        // Read from the p-values shown, never from a tie-free minimum (v0.16.2 did, and contradicted itself with ties).
        let powerNote = '';
        if (pw.length && !pw.some((p) => p.significant)) {
          const allExact = pw.every((p) => p.method === 'exact' && p.nonZero === n);
          const bound = 2 / 2 ** n;
          powerNote =
            allExact && bound > holmFirst
              ? ` Every pair was tested exactly (no ties or zero differences): with n = ${n} the exact signed-rank test cannot give a two-sided p below 2/2^${n} = ${sig3(bound)}, above the first Holm threshold 0.05/${pw.length} = ${sig3(holmFirst)}, so no pair could reach significance at this sample size. Read the ranks and the paired effect sizes instead.`
              : ` The smallest raw pairwise p is ${pCell(minP)}, above the first Holm threshold 0.05/${pw.length} = ${sig3(holmFirst)}.`;
        }
        const nNormal = pw.length - nExact;
        const approxNote =
          nNormal && n <= 25
            ? ` ${nNormal} pair(s) have tied or zero differences, so the exact test does not apply and the normal approximation is used; at n = ${n} its p-values are approximate.`
            : '';
        const nemenyiText = !applied
          ? ` ${om.notApplied}.`
          : Number.isFinite(cd)
            ? ` Nemenyi CD (α = 0.05) = ${fmt(cd, 2)} ranks → ${nemPairs.length} pair(s) differ${nemPairs.length ? `: ${nemPairs.map((p) => `${short(p.better.name)} ranks better than ${short(p.worse.name)}`).join('; ')}` : ''}.`
            : ' Nemenyi CD is not tabulated for more than 10 models.';
        md.push(
          `## ${ds} — ${structure} — ${metric}`,
          '',
          `${k} models × ${n} complete cases${m.droppedCases.length ? ` (${m.droppedCases.length} incomplete excluded)` : ''}. ${om.text}.${smallN(n, k)}${nemenyiText} ${pw.filter((p) => p.significant).length}/${pw.length} pairwise Wilcoxon comparisons significant after Holm (${nExact} exact, ${nNormal} normal approximation).${approxNote}${powerNote}${externalNote}`,
          '',
          `| Model | Mean ± SD | Median [IQR] | Mean rank | Paired median Δ vs ${short(top.name)} [descriptive 95% CI] | Missing |`,
          '|---|---|---|---|---|---|',
          ...rows.map((r) => {
            const e = eff.get(r.name)!;
            return `| ${short(r.name)} | ${fmt(r.d.mean)} ± ${fmt(r.d.sd)} | ${fmt(r.d.median)} [${fmt(r.d.q1)}–${fmt(r.d.q3)}] | ${r.rank.toFixed(2)} | ${r.j === top.j ? 'reference' : `${fmt(e.med)} [${fmt(e.ci[0])}, ${fmt(e.ci[1])}]`} | ${r.missing} |`;
          }),
          ''
        );
      }
      const crossRows: (string | number)[][] = [];
      for (const pair of fixed ? crossDatasetPairs(sDatasets) : []) {
        const cross = crossDatasetSummary(sRecords, { label: 1, metric, datasets: pair }).filter((r) => r.median.some(Number.isFinite));
        if (!cross.length) continue;
        const dagger = (name: string) => pair.some((d) => inTraining(name, d));
        if (cross.some((r) => dagger(r.model))) anyDagger = true;
        anyCross = true;
        crossRows.push(
          ...cross.map((r) => [pair[0], pair[1], keyOut(r.model), r.n[0]!, r.n[1]!, r.median[0]!, r.median[1]!, r.median[0]! - r.median[1]!, r.pValue, r.effectSize, r.method ?? ''])
        );
        md.push(
          `## Across datasets — ${pair[0]} vs ${pair[1]} — ${structure} — ${metric}`,
          '',
          'Two different case sets with the same post-processing (independent groups).',
          '',
          `| Model | Median ${pair[0]} (n) | Median ${pair[1]} (n) | Δ | Mann-Whitney p (method) | r |`,
          '|---|---|---|---|---|---|',
          ...cross.map(
            (r) =>
              `| ${model(r.model)}${dagger(r.model) ? ' †' : ''} | ${fmt(r.median[0]!)} (${r.n[0]}) | ${fmt(r.median[1]!)} (${r.n[1]}) | ${fmt(r.median[0]! - r.median[1]!)} | ${pCell(r.pValue)}${r.method ? ` (${r.method})` : ''} | ${fmt(r.effectSize, 2)} |`
          ),
          ''
        );
      }
      if (crossRows.length)
        files[`cross_dataset_${structure}_${metric}.csv`] = csv([
          ['dataset_a', 'dataset_b', 'model', 'n_a', 'n_b', 'median_a', 'median_b', 'delta_median', 'mann_whitney_p', 'rank_biserial', 'mann_whitney_method'],
          ...crossRows,
        ]);
    }
  }
  if (notAcross.length) md.push(notAcross.join(' '), '');
  files['summary.csv'] = csv(summary);
  files['friedman.csv'] = csv(friedman);
  files['nemenyi_pairs.csv'] = csv(nemenyi);

  const lesions = lesionDetectionRows(records);
  if (lesions.length) {
    files['lesion_detection.csv'] = csv([
      ['dataset', 'model', 'cases', 'min_volume_ml', 'ref_lesions', 'tp', 'fn', 'fp_components', 'sensitivity', 'ci95_lo', 'ci95_hi', 'fp_per_case'],
      ...lesions.map((l) => [l.dataset, keyOut(l.model), l.cases, l.minVolumeMl, l.refLesions, l.tp, l.fn, l.fpComponents, l.sensitivity, l.ciLow, l.ciHigh, l.fpPerCase]),
    ]);
    md.push(
      '## Lesion detection (tumour)',
      '',
      '| Dataset | Model | Cases | Lesions | Sensitivity [Wilson 95% CI] | FP components / case |',
      '|---|---|---|---|---|---|',
      ...lesions.map(
        (l) =>
          `| ${l.dataset} | ${model(l.model)} | ${l.cases} | ${l.tp}/${l.refLesions} | ${fmt(l.sensitivity)} [${fmt(l.ciLow)}, ${fmt(l.ciHigh)}] | ${fmt(l.fpPerCase, 2)} |`
      ),
      ''
    );
  }
  const volumes = structures.flatMap(({ id, name }) => volumeAgreementRows(projectStructure(records, id)).map((v) => ({ structure: name, ...v })));
  if (volumes.length) {
    files['volume_agreement.csv'] = csv([
      ['dataset', 'structure', 'model', 'n', 'n_without_volume', 'mean_ref_ml', 'mean_pred_ml', 'bias_ml', 'sd_diff_ml', 'loa_low_ml', 'loa_high_ml', 'icc_a1', 'icc_ci95_lo', 'icc_ci95_hi'],
      ...volumes.map((v) => [v.dataset, v.structure, keyOut(v.model), v.n, v.nWithoutVolume, v.meanRefMl, v.meanPredMl, v.bias, v.sdDiff, v.loaLow, v.loaHigh, v.icc, v.iccLow, v.iccHigh]),
    ]);
    const small = volumes.filter((v) => v.n < 5);
    const oneDataset = new Set(volumes.map((v) => v.dataset)).size === 1;
    const without = volumes.reduce((a, v) => a + v.nWithoutVolume, 0);
    md.push(
      '## Volume agreement (mL)',
      '',
      '| Dataset | Structure | Model | n | Mean ref / pred | Bias (pred − ref) | 95% limits of agreement | ICC(A,1) [95% CI] |',
      '|---|---|---|---|---|---|---|---|',
      ...volumes.map(
        (v) =>
          `| ${v.dataset} | ${v.structure} | ${model(v.model)} | ${v.n} | ${fmt(v.meanRefMl, 0)} / ${fmt(v.meanPredMl, 0)} | ${fmt(v.bias, 1)} | ${fmt(v.loaLow, 1)} to ${fmt(v.loaHigh, 1)} | ${fmt(v.icc)} [${fmt(v.iccLow)}, ${fmt(v.iccHigh)}] |`
      ),
      '',
      ...(small.length
        ? [
            `ICC with fewer than 5 cases (${small.map((v) => (oneDataset ? model(v.model) : `${model(v.model)} on ${v.dataset}`)).join(', ')}): the interval is too wide to read; report the Bland–Altman limits instead.`,
            '',
          ]
        : []),
      ...(without
        ? [`${without} case(s) without a recorded or derivable volume are left out (older records with equal predicted and reference voxel counts carry no voxel size).`, '']
        : [])
    );
  }

  const variants = [...new Set(records.map(postprocessLabel))].sort();
  const lccRecords = records.filter((r) => r.postprocess?.includes('lcc'));
  const lccLiver = lccRecords.filter((r) => r.labelGroups === 'liver-tumour').length;
  const lccWording = lccLiver === lccRecords.length ? 'all' : lccLiver === 0 ? 'none' : 'some';
  const postText = variants.some(Boolean)
    ? ` Post-processing: ${variants
        .map((v) => (v ? `${v.split('+').map((o) => postprocessText(o, lccWording)).join(', then ')} [${v}]` : 'none recorded (raw model output)'))
        .join('; ')}. The post-processing is recorded per record and each variant is analysed as its own dataset (suffix in brackets), never pooled with other variants.`
    : ' No post-processing is recorded on these records (no largest-connected-component or field-of-view filtering), so HD95/ASSD include any distant false-positive islands.';
  const hasNsd = records.some((r) => r.segmentation?.some((m) => m.nsd2Mm !== undefined));
  const extraScoring = [
    hasNsd
      ? 'Normalised Surface Dice (NSD) at τ = 2 mm and 5 mm: the fraction of the surface voxels of both masks lying within τ of the other surface, from the same surface distances as HD95 and ASSD (both masks empty = 1, exactly one empty = 0; higher is better). It counts surface voxels (as MONAI’s compute_surface_dice does); Nikolov et al. weight surface elements by area (2021), so values can differ slightly from theirs.'
      : '',
    lesions.length
      ? `Lesion detection: reference lesions are 26-connected components of the reference tumour mask with volume ≥ ${[...new Set(lesions.map((l) => l.minVolumeMl))].join('/')} mL (the minimum recorded with the results; 0.5 mL is the default and can be changed). Reference lesions and predicted tumour components are matched one to one over the pairs that overlap: the most pairs (maximum-cardinality matching), then the largest total overlap, then lesions first in raster order (Hungarian algorithm); a matched lesion is detected, so one predicted component spanning two lesions detects one of them; predicted tumour components of at least the same volume that touch no reference tumour are false positives. Sensitivity is pooled over lesions with a Wilson 95% CI (lesions within a patient are treated as independent, so the CI is optimistic).`
      : '',
    volumes.length
      ? 'Volume agreement: predicted vs reference volume (mL) per structure, model and dataset — Bland–Altman bias (pred − ref) with 95% limits of agreement (bias ± 1.96 SD) and ICC(A,1) (two-way random effects, absolute agreement, single rater) with its 95% CI (McGraw & Wong 1996, case A).'
      : '',
  ]
    .filter(Boolean)
    .map((t) => ` ${t}`)
    .join('');
  md.push(
    '## Methods (auto-generated)',
    '',
    `Runtime, as recorded with the results: ${runtimeSummary(records)}.${postText}`,
    '',
    ...(anyGroups
      ? [
          'Scoring: whole liver = liver ∪ tumour labels of each model, mapped from its own label space (models without a tumour class are scored on their liver label against the whole-liver reference, so this comparison also measures whether a model includes large tumours in the organ); tumour = tumour label (only models with a tumour class). This holds for the records scored with the liver/tumour groups; any other structure is named from the label names recorded with the results, or label_<n> when none are recorded.',
          '',
        ]
      : []),
    `Measures: Dice, IoU, HD95 and ASSD (exact Euclidean distances between surface voxels, with the voxel spacing, mm). Both masks empty: Dice = 1, HD95 = ASSD = 0. A case has no value for a measure when exactly one mask is empty (Dice = 0; HD95, ASSD and NSD undefined) or because surface distances were not computed for it (HD95, ASSD and NSD); such a case is left out of that measure's analysis for every model (complete cases only) and counted per model under Missing.${extraScoring}`,
    '',
    `Statistics: Friedman test on per-case scores (complete cases; when a model was run on a case more than once, the later record replaces the earlier one), with the Iman-Davenport F (Iman & Davenport 1980), which Demšar (2006) prefers to the χ² approximation; both are approximate for small N, and when every case ranks the models the same way F is infinite and has no p. Where the (k!)ᴺ rank permutations number at most 10^6, the exact permutation p of the Friedman statistic is given too; when every case ranks the models the same way it is (k!)¹⁻ᴺ at any N, since only the k! configurations with all cases alike are as extreme. Mean ranks with the Nemenyi critical difference (Demšar 2006); Nemenyi pairs are listed only when the omnibus test rejects at α = 0.05 — the exact permutation p where it is given, else the Iman-Davenport p. Pairwise Wilcoxon signed-rank tests, two-sided: exact (as scipy.stats.wilcoxon method="exact" and R's wilcox.test) when no difference is zero or tied and n ≤ 25, otherwise the normal approximation with continuity correction (zero differences dropped); each section says how many pairs used which. The exact cutoff of 25 is narrower than SciPy's default (method="auto" uses the exact test up to n = 50), and values equal to 12 significant digits count as tied. Holm’s correction is applied within each dataset × structure × measure, over its k(k−1)/2 model pairs; there is no correction across measures, structures or datasets. Paired median difference versus the top-ranked model with a percentile bootstrap 95% CI (2000 resamples, fixed seed; descriptive, not a hypothesis test). Several studies of one patient are treated as independent cases (patient ids are not used), so p-values and intervals are optimistic when a dataset holds repeat studies of a patient.${
      anyCross
        ? ' Across datasets: two-sided Mann-Whitney U (exact when there are no ties and each group has at most 25 cases, otherwise the normal approximation with tie and continuity correction; SciPy’s default uses the exact test only when a group has at most 8 values) with rank-biserial r per model, only between different datasets with the same post-processing; a dataset is never compared with its own post-processed variant (the same cases: that would be a paired comparison, which this report does not make). The datasets may differ in patients, scanners, slice thickness, contrast phase, disease burden and annotation protocol, so this contrast is descriptive (confounded), not a causal domain-shift estimate.'
        : ''
    }`,
    ''
  );
  if (anyDagger)
    md.push(
      '† Model evaluated on (a subset of) its own training data — resubstitution, optimistic; rank it separately from external models.',
      ''
    );
  if (methodsNotes.length) md.push('### Datasets and models', '', ...methodsNotes.map((n) => `- ${mdText(n)}`), '');
  files['REPORT.md'] = md.join('\n');
  return files;
}
