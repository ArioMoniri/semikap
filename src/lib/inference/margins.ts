/**
 * The margin between the top two class scores (#135), after the sliding-window step
 * (src/lib/inference/sliding-window.ts, {@link SliceMargins}): carried from the model grid
 * to the slices a reader sees, summed up per case, and put in words (pure).
 *
 * What the number is: at a voxel the model labels (anything but background), its blended
 * score for that label minus the next highest blended score; the mean of that over a slice
 * or a case. Small means the top two classes were close. The scores are not calibrated, so
 * the margin ranks cases and slices of one model only; it says nothing across models.
 */
import type { SliceMargins } from './sliding-window';
import { affineRasToLps, voxelToWorld, type Affine, type Vec3, type VolumeGeometry } from '../ohif/geometry';

/** Voxel of `g` at patient point p (LPS); the directions of a stack are orthonormal. */
function worldToVoxel(g: VolumeGeometry, p: Vec3): Vec3 {
  const d = g.direction;
  const rel = [p[0] - g.origin[0], p[1] - g.origin[1], p[2] - g.origin[2]];
  const proj = (axis: number) => rel[0]! * d[axis * 3]! + rel[1]! * d[axis * 3 + 1]! + rel[2]! * d[axis * 3 + 2]!;
  return [proj(0) / g.spacing[0], proj(1) / g.spacing[1], proj(2) / g.spacing[2]];
}

/** One line on what the score is, for the record and the screen. */
export const MARGIN_DESCRIPTION =
  'Mean margin between the top two class scores over the voxels the model labels; lower means the top two classes were closer. The scores are not calibrated, so it ranks cases of this one model only.';

/** Why there is no margin for a model with one output channel. */
export const ONE_CHANNEL_REASON = 'The model gives one class score per voxel, so there is no second score to compare with.';
/** Why there is no margin for a model run on the whole volume at once. */
export const WHOLE_VOLUME_REASON = 'The margin is worked out in the sliding-window step, and this model runs on the whole volume at once.';

/** The margins of one run, on the grid the run was given (its third axis), or why there are none. */
export type RunMargins =
  | {
      available: true;
      /** Per slice of the run's input grid and label (sums and counts as {@link SliceMargins}). */
      slices: SliceMargins;
      /** The whole case, per label, counted on the model's own grid: `sum[l]`, `count[l]`. */
      caseSum: number[];
      caseCount: number[];
    }
  | { available: false; reason: string };

/**
 * The sliding window's margins (on the model grid) for a run whose input had `inputSlices`
 * slices: slice k of the input takes the model slice the labels are brought back from
 * (nearest neighbour, as `resampleNearest`), and the case totals are those of the model grid.
 */
export function runMargins(m: SliceMargins | null, inputSlices: number): RunMargins {
  if (!m) return { available: false, reason: ONE_CHANNEL_REASON };
  const C = m.numClasses;
  const sum = new Float64Array(inputSlices * C);
  const count = new Uint32Array(inputSlices * C);
  const rz = m.slices / inputSlices;
  for (let k = 0; k < inputSlices; k++) {
    const s = Math.min(m.slices - 1, Math.floor((k + 0.5) * rz));
    sum.set(m.sum.subarray(s * C, s * C + C), k * C);
    count.set(m.count.subarray(s * C, s * C + C), k * C);
  }
  const caseSum = new Array<number>(C).fill(0);
  const caseCount = new Array<number>(C).fill(0);
  for (let z = 0; z < m.slices; z++) {
    for (let l = 1; l < C; l++) {
      caseSum[l] += m.sum[z * C + l]!;
      caseCount[l] += m.count[z * C + l]!;
    }
  }
  return { available: true, slices: { numClasses: C, slices: inputSlices, sum, count }, caseSum, caseCount };
}

/** One slice's mean margin over every label but background; null where none is drawn. */
function meanOf(m: SliceMargins, z: number): { mean: number | null; voxels: number } {
  const C = m.numClasses;
  let sum = 0;
  let n = 0;
  for (let l = 1; l < C; l++) {
    sum += m.sum[z * C + l]!;
    n += m.count[z * C + l]!;
  }
  return { mean: n > 0 ? sum / n : null, voxels: n };
}

/** The case's mean margin, overall and per label (labels with no voxel left out). */
export function caseMargin(r: Extract<RunMargins, { available: true }>): {
  mean: number | null;
  voxels: number;
  labels: Array<{ value: number; mean: number; voxels: number }>;
} {
  let sum = 0;
  let n = 0;
  const labels: Array<{ value: number; mean: number; voxels: number }> = [];
  for (let l = 1; l < r.caseSum.length; l++) {
    const c = r.caseCount[l]!;
    if (c === 0) continue;
    sum += r.caseSum[l]!;
    n += c;
    labels.push({ value: l, mean: r.caseSum[l]! / c, voxels: c });
  }
  return { mean: n > 0 ? sum / n : null, voxels: n, labels };
}

/** Per slice (index from 0), the mean margin over every label and the voxels it is the mean of. */
export interface SliceScore {
  index: number;
  mean: number;
  voxels: number;
}

/**
 * The run's per-slice margins on another grid of the same lattice (the viewer's stack): slice
 * z of the run's input (voxel → RAS affine `input.affineRas`) is slice k of `target` when the
 * input's third axis runs along the target's slice axis. Null when it does not (a model that
 * takes the image in another voxel order whose third axis is not the viewer's slice axis):
 * a slice of the input is then not a slice the reader sees. Slices with no label are left out.
 */
export function sliceScoresOn(m: SliceMargins, input: { dims: readonly [number, number, number]; affineRas: Affine }, target: VolumeGeometry): SliceScore[] | null {
  const lps = affineRasToLps(input.affineRas);
  const at = (i: number, j: number, k: number) => worldToVoxel(target, voxelToWorld(lps, [i, j, k]));
  const o = at(0, 0, 0);
  const di = at(1, 0, 0)[2] - o[2];
  const dj = at(0, 1, 0)[2] - o[2];
  const dk = at(0, 0, 1)[2] - o[2];
  if (Math.abs(di) > 0.01 || Math.abs(dj) > 0.01 || Math.abs(Math.abs(dk) - 1) > 0.01) return null;
  if (m.slices !== input.dims[2]) return null;
  const out: SliceScore[] = [];
  for (let z = 0; z < m.slices; z++) {
    const k = Math.round(o[2] + dk * z);
    if (k < 0 || k >= target.dims[2]) continue;
    const { mean, voxels } = meanOf(m, z);
    if (mean !== null) out.push({ index: k, mean, voxels });
  }
  return out.sort((a, b) => a.index - b.index);
}

/** The slices of the input grid itself (index = the input's own third-axis index). */
export function sliceScoresOfInput(m: SliceMargins): SliceScore[] {
  const out: SliceScore[] = [];
  for (let z = 0; z < m.slices; z++) {
    const { mean, voxels } = meanOf(m, z);
    if (mean !== null) out.push({ index: z, mean, voxels });
  }
  return out;
}

/** Share of the labelled slices counted as the least sure (at least one). */
const LEAST_SURE_SHARE = 0.1;

export interface LeastSure {
  /** The slice with the lowest mean margin. */
  slice: SliceScore;
  /** The least sure slices: the lowest tenth of the labelled ones (at least one), in slice order. */
  slices: number[];
  /** The run of consecutive least sure slices around `slice`: first and last index. */
  from: number;
  to: number;
}

/** Where the model was least sure, or null with no labelled slice. Ties go to the lower slice. */
export function leastSure(scores: readonly SliceScore[]): LeastSure | null {
  if (scores.length === 0) return null;
  const ranked = [...scores].sort((a, b) => a.mean - b.mean || a.index - b.index);
  const n = Math.max(1, Math.ceil(scores.length * LEAST_SURE_SHARE));
  const set = new Set(ranked.slice(0, n).map((s) => s.index));
  const slice = ranked[0]!;
  let from = slice.index;
  let to = slice.index;
  while (set.has(from - 1)) from--;
  while (set.has(to + 1)) to++;
  return { slice, slices: [...set].sort((a, b) => a - b), from, to };
}

/** A margin as shown: two decimals, or three below 0.1. */
export function marginText(v: number): string {
  return v < 0.1 ? v.toFixed(3) : v.toFixed(2);
}

/**
 * Review › Run's line: "Least sure around slices a to b" with the slices numbered as the
 * viewer shows them (`number`), and the margin it is about.
 */
export function leastSureLine(l: LeastSure, number: (index: number) => number): string {
  const a = number(l.from);
  const b = number(l.to);
  const where = a === b ? `Least sure around slice ${a}` : `Least sure around slices ${Math.min(a, b)} to ${Math.max(a, b)}`;
  return `${where}: lowest mean margin between the top two class scores ${marginText(l.slice.mean)}, on slice ${number(l.slice.index)}. It ranks slices of this model only.`;
}

/**
 * Why a model can give no margin, known before it runs, or null: one that runs on the whole
 * volume at once, or names fewer than two classes. (A model whose output turns out to have
 * one channel says so after the run.)
 */
export function marginUnavailable(manifest: { inference: { type: string }; output: { labels: Readonly<Record<number, string>> } }): string | null {
  if (manifest.inference.type !== 'sliding_window') return WHOLE_VOLUME_REASON;
  if (Object.keys(manifest.output.labels).length < 2) return ONE_CHANNEL_REASON;
  return null;
}
