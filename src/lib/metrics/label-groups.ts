/**
 * Label-group scoring: score unions of labels as one structure.
 *
 * Liver models label parenchyma (1) and tumour (2) separately, and so do
 * ground truths — but whole-organ agreement (liver ∪ tumour) is what a
 * liver-segmentation benchmark reports, and calling a tumour voxel "liver"
 * is not an organ-segmentation error. Groups make that explicit.
 *
 * Fixed liver/tumour groups recognised from a model's label names. The
 * interactive label mapping a person saves in Review (../labels) is a
 * different thing and is not used here. Ported from the released line (v0.16.2).
 */

import { segmentationMetrics, type SegMetrics, type SegMetricsOptions } from './segmentation';
import { lesionDetection, type LesionDetection } from './lesions';

export interface LabelGroup {
  /** Label id reported in SegMetrics.label for this group. */
  id: number;
  name: string;
  members: number[];
}

export const LIVER_TUMOUR_GROUPS: readonly LabelGroup[] = [
  { id: 1, name: 'liver (whole organ: liver ∪ tumour)', members: [1, 2] },
  { id: 2, name: 'tumour', members: [2] },
];

export function groupMask(mask: Uint8Array, members: readonly number[]): Uint8Array {
  const set = new Uint8Array(256);
  for (const m of members) set[m] = 1;
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) out[i] = set[mask[i]!]!;
  return out;
}

export function scoreLabelGroups(
  ref: Uint8Array,
  pred: Uint8Array,
  dims: [number, number, number],
  spacing: [number, number, number],
  groups: readonly LabelGroup[],
  opts: SegMetricsOptions = {}
): SegMetrics[] {
  return groups.map((g) => ({
    ...segmentationMetrics(groupMask(ref, g.members), groupMask(pred, g.members), dims, spacing, 1, opts),
    label: g.id,
  }));
}

/** A group whose members differ between the reference and the prediction label spaces. */
export interface MappedLabelGroup {
  id: number;
  name: string;
  refMembers: number[];
  predMembers: number[];
}

/** A tumour name in any model: "liver tumour", "hepatic lesion", a plain "tumor", "HCC". */
const TUMOUR_RE = /^(liver|hepatic)[ _-]?(tumou?r|lesion|mass|cancer)s?$|^tumou?rs?$|^hcc$/i;
/**
 * A bare "lesion" / "mass" / "cancer": the liver tumour only in a model whose
 * other labels are all liver (or background). In a multi-organ model it could
 * be any organ's. (v0.16.2 accepted it in any model.)
 */
const BARE_TUMOUR_RE = /^(lesion|mass|cancer)s?$/i;
const LIVER_RE = /^liver([ _-]?parenchyma)?$/i;
const BACKGROUND_RE = /^(background|bg)?$/i;

/**
 * Canonical liver/tumour groups for a model from its manifest label names.
 * Reference convention (catalogue GT): 1 = liver parenchyma, 2 = tumour.
 */
export function groupsForModelLabels(labels: Record<number, string>): MappedLabelGroup[] {
  const entries = Object.entries(labels).map(([k, v]) => [Number(k), v.trim()] as const);
  const liver = entries.filter(([, n]) => LIVER_RE.test(n)).map(([k]) => k);
  const liverOnly = entries.every(([k, n]) => k === 0 || BACKGROUND_RE.test(n) || LIVER_RE.test(n) || BARE_TUMOUR_RE.test(n));
  const tumour = entries.filter(([, n]) => TUMOUR_RE.test(n) || (liverOnly && BARE_TUMOUR_RE.test(n))).map(([k]) => k);
  if (!liver.length) throw new Error('Model has no "liver" output label; cannot score against liver ground truth.');
  const groups: MappedLabelGroup[] = [
    { id: 1, name: LIVER_TUMOUR_GROUPS[0]!.name, refMembers: [1, 2], predMembers: [...liver, ...tumour].sort((a, b) => a - b) },
  ];
  if (tumour.length) groups.push({ id: 2, name: 'tumour', refMembers: [2], predMembers: tumour });
  return groups;
}

export function scoreLabelGroupsMapped(
  ref: Uint8Array,
  pred: Uint8Array,
  dims: [number, number, number],
  spacing: [number, number, number],
  groups: readonly MappedLabelGroup[],
  opts: SegMetricsOptions = {}
): SegMetrics[] {
  return groups.map((g) => ({
    ...segmentationMetrics(groupMask(ref, g.refMembers), groupMask(pred, g.predMembers), dims, spacing, 1, opts),
    label: g.id,
  }));
}

/**
 * Tumour inclusion: fraction of reference tumour voxels (ref ∈ tumourRefMembers) that the
 * prediction labels as whole liver (pred ∈ liverPredMembers — liver ∪ tumour labels of the
 * model). Answers "does the model's organ include the tumour?" — models without a tumour
 * class that exclude large tumours from the liver score low. Undefined without reference tumour.
 */
export function tumourInclusion(
  ref: Uint8Array,
  pred: Uint8Array,
  liverPredMembers: readonly number[],
  tumourRefMembers: readonly number[] = [2]
): number | undefined {
  const inRef = new Uint8Array(256);
  for (const m of tumourRefMembers) inRef[m] = 1;
  const inPred = new Uint8Array(256);
  for (const m of liverPredMembers) inPred[m] = 1;
  let n = 0;
  let hit = 0;
  const len = Math.min(ref.length, pred.length);
  for (let i = 0; i < len; i++) {
    if (!inRef[ref[i]!]) continue;
    n++;
    if (inPred[pred[i]!]) hit++;
  }
  return n ? hit / n : undefined;
}

/**
 * Per-group segmentation metrics plus lesion-wise detection of the tumour group
 * (absent for models without a tumour class). Shared by the headless runner and
 * the re-scorer so both record the same fields.
 */
export function scoreLiverTumourCase(
  ref: Uint8Array,
  pred: Uint8Array,
  dims: [number, number, number],
  spacing: [number, number, number],
  groups: readonly MappedLabelGroup[],
  opts: SegMetricsOptions & { minLesionMl?: number } = {}
): { segmentation: SegMetrics[]; labelGroups: 'liver-tumour'; lesions?: LesionDetection; tumourInclusion?: number } {
  const segmentation = scoreLabelGroupsMapped(ref, pred, dims, spacing, groups, opts);
  const liver = groups.find((g) => g.id === 1);
  const inc = liver ? tumourInclusion(ref, pred, liver.predMembers) : undefined;
  const incl = inc === undefined ? {} : { tumourInclusion: inc };
  // The marker the report needs before it calls label 1 "whole liver" (../benchmark/report-tables).
  const labelGroups = 'liver-tumour' as const;
  const t = groups.find((g) => g.id === 2);
  if (!t) return { segmentation, labelGroups, ...incl };
  const lesions = lesionDetection(groupMask(ref, t.refMembers), groupMask(pred, t.predMembers), dims, spacing, opts.minLesionMl);
  return { segmentation, labelGroups, lesions, ...incl };
}

/** Binary ref/pred masks per canonical group (for the in-app scoring worker). */
export function canonicalGroupMasks(
  ref: Uint8Array,
  pred: Uint8Array,
  predLabels: Record<number, string>
): Array<{ id: number; name: string; ref: Uint8Array; pred: Uint8Array }> {
  return groupsForModelLabels(predLabels).map((g) => ({
    id: g.id,
    name: g.name,
    ref: groupMask(ref, g.refMembers),
    pred: groupMask(pred, g.predMembers),
  }));
}
