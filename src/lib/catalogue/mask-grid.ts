/**
 * Mask comparison grid: every model's prediction on the same key slice of a
 * catalogue case, next to the reference (ported from v0.16.2's
 * src/lib/benchmark/mask-compare.ts and MaskCompareGrid; #192, S9).
 *
 * The key slice is the axial slice with the most reference voxels, shown in
 * radiological view: patient right on the image's left, anterior up (the
 * volume read in LPS voxel order, whatever its stored order). Only small 2-D
 * tiles are kept (at most {@link TILE_MAX} pixels a side), so many cases and
 * models fit in memory; the reference itself is kept run-length coded, so a
 * mask imported later (a `<model>__<case>.nii.gz` file from a run elsewhere)
 * can be scored on the whole volume, the way the batch scores a prediction.
 *
 * Outlines are an erosion (a separable running minimum), linear in the
 * pixels, so drawing a grid does not stall the page (v0.16.2, 1eb40a3).
 * Pure: no DOM, no I/O.
 */

import { affineSpacing, axisTransform, type OrientedVolume } from '../inference/orientation';
import { groupsForModelLabels, scoreLiverTumourCase } from '../metrics/label-groups';
import type { ScalarVolume } from '../ohif/volume-readers';

/** Largest tile side kept, in pixels. */
export const TILE_MAX = 256;

/** How a source volume is read in radiological (LPS) order. */
interface LpsPlan {
  dims: [number, number, number];
  start: number;
  step: [number, number, number];
}

function lpsPlan(vol: Pick<OrientedVolume, 'dims' | 'affineRas'>): LpsPlan {
  const { perm, flip } = axisTransform(vol.affineRas, 'LPS');
  const sd = vol.dims;
  const dims: [number, number, number] = [sd[perm[0]]!, sd[perm[1]]!, sd[perm[2]]!];
  const stride = [1, sd[0], sd[0] * sd[1]];
  const step = [0, 1, 2].map((o) => (flip[o] ? -1 : 1) * stride[perm[o]!]!) as [number, number, number];
  let start = 0;
  for (let o = 0; o < 3; o++) if (flip[o]) start += (dims[o] - 1) * stride[perm[o]!]!;
  return { dims, start, step };
}

/** Source index of LPS voxel (i, j, k). */
const at = (p: LpsPlan, i: number, j: number, k: number) => p.start + i * p.step[0] + j * p.step[1] + k * p.step[2];

/** The tiles of one case: CT (soft-tissue window, 0..255) and reference, on its key slice. */
export interface CaseSlices {
  /** Key slice in LPS order (0 = most inferior). */
  z: number;
  /** The same slice as a source slice index, when the image is stored axially; else -1. */
  sliceIndex: number;
  width: number;
  height: number;
  /** Downsampling factor from the full slice. */
  factor: number;
  ct: Uint8Array;
  /** 1 liver, 2 tumour. */
  reference: Uint8Array;
}

/** A model's tile: its whole-liver prediction on the key slice. */
export interface PredictionTile {
  mask: Uint8Array;
  /** Dice of the whole liver on the key slice only (at full resolution): a reading aid. */
  sliceDice: number;
}

/** The LPS slice with the most foreground. */
function keySlice(ref: Uint8Array, p: LpsPlan): number {
  const [w, h, d] = p.dims;
  let best = 0;
  let bestN = -1;
  for (let k = 0; k < d; k++) {
    let n = 0;
    for (let j = 0; j < h; j++) {
      let s = at(p, 0, j, k);
      for (let i = 0; i < w; i++, s += p.step[0]) if (ref[s]) n++;
    }
    if (n > bestN) {
      bestN = n;
      best = k;
    }
  }
  return best;
}

/** One full-resolution LPS slice of a volume, as a callback per pixel. */
function eachPixel(p: LpsPlan, k: number, fn: (i: number, j: number, src: number) => void): void {
  const [w, h] = p.dims;
  for (let j = 0; j < h; j++) {
    let s = at(p, 0, j, k);
    for (let i = 0; i < w; i++, s += p.step[0]) fn(i, j, s);
  }
}

const tileSize = (w: number, h: number) => {
  const factor = Math.max(1, Math.ceil(Math.max(w, h) / TILE_MAX));
  return { factor, width: Math.ceil(w / factor), height: Math.ceil(h / factor) };
};

/** Nearest (top-left) sampling of a label slice. */
function sampleLabels(p: LpsPlan, k: number, vol: ArrayLike<number>, map: (v: number) => number): Uint8Array {
  const { factor, width, height } = tileSize(p.dims[0], p.dims[1]);
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) out[y * width + x] = map(vol[at(p, x * factor, y * factor, k)]!);
  return out;
}

/** The case's key slice: CT in a soft-tissue window (W 400 / L 40) and the reference. */
export function buildCaseSlices(image: ScalarVolume, reference: Uint8Array, window: { level: number; width: number } = { level: 40, width: 400 }): CaseSlices {
  const p = lpsPlan(image);
  const z = keySlice(reference, p);
  const [w, h] = p.dims;
  const { factor, width, height } = tileSize(w, h);
  const sum = new Float64Array(width * height);
  const n = new Uint32Array(width * height);
  eachPixel(p, z, (i, j, s) => {
    const t = Math.floor(j / factor) * width + Math.floor(i / factor);
    sum[t] += image.voxels[s]!;
    n[t]!++;
  });
  const lo = window.level - window.width / 2;
  const ct = new Uint8Array(width * height);
  for (let t = 0; t < ct.length; t++) ct[t] = Math.max(0, Math.min(255, Math.round(((sum[t]! / Math.max(1, n[t]!) - lo) / window.width) * 255)));
  // An axial image: the key slice is one stored slice.
  const sliceIndex = p.step[0] !== 0 && Math.abs(p.step[2]) === image.dims[0] * image.dims[1] ? (p.step[2] > 0 ? z : image.dims[2] - 1 - z) : -1;
  return { z, sliceIndex, width, height, factor, ct, reference: sampleLabels(p, z, reference, (v) => v) };
}

/** A model's whole-liver prediction (labels `liver`, its liver and tumour labels) on the case's key slice. */
export function predictionTile(slices: CaseSlices, image: Pick<ScalarVolume, 'dims' | 'affineRas'>, prediction: Uint8Array, liver: readonly number[], reference?: Uint8Array): PredictionTile {
  const p = lpsPlan(image);
  const isLiver = new Uint8Array(256);
  for (const l of liver) isLiver[l] = 1;
  let inter = 0;
  let a = 0;
  let b = 0;
  if (reference) {
    eachPixel(p, slices.z, (_i, _j, s) => {
      const r = reference[s] ? 1 : 0;
      const q = isLiver[prediction[s]!]!;
      inter += r & q;
      a += r;
      b += q;
    });
  } else {
    // Without the full reference, on the tile.
    const m = sampleLabels(p, slices.z, prediction, (v) => isLiver[v]!);
    for (let t = 0; t < m.length; t++) {
      const r = slices.reference[t] ? 1 : 0;
      inter += r & m[t]!;
      a += r;
      b += m[t]!;
    }
  }
  return { mask: sampleLabels(p, slices.z, prediction, (v) => isLiver[v]!), sliceDice: a + b ? (2 * inter) / (a + b) : 1 };
}

/* Run-length coded reference (value, run) pairs. */

export function encodeRle(mask: Uint8Array): Uint32Array {
  const out: number[] = [];
  let i = 0;
  while (i < mask.length) {
    const v = mask[i]!;
    let j = i + 1;
    while (j < mask.length && mask[j] === v) j++;
    out.push(v, j - i);
    i = j;
  }
  return Uint32Array.from(out);
}

export function decodeRle(rle: Uint32Array, length: number): Uint8Array {
  const out = new Uint8Array(length);
  let o = 0;
  for (let r = 0; r + 1 < rle.length; r += 2) {
    const v = rle[r]!;
    const n = rle[r + 1]!;
    if (v) out.fill(v, o, o + n);
    o += n;
  }
  if (o !== length) throw new Error('The kept reference does not fit this case.');
  return out;
}

/**
 * `<model>__<case>.nii[.gz]`: a mask a run elsewhere wrote for a case. The
 * case is what follows the last `__` and must be one of `caseIds` exactly; a
 * model name may hold `__` itself. Otherwise a plain reason, naming no file.
 */
export function parseMaskFileName(name: string, caseIds: readonly string[]): { model: string; caseId: string } | { problem: string } {
  const base = name.split(/[\\/]/).pop() ?? '';
  const ext = /\.nii(\.gz)?$/i.exec(base);
  if (!ext) return { problem: 'is not a NIfTI file (.nii or .nii.gz)' };
  const stem = base.slice(0, ext.index);
  if (/\.(nii|gz)$/i.test(stem)) return { problem: 'has a doubled extension (like .nii.gz.nii.gz); name it <model>__<case>.nii.gz' };
  const cut = stem.lastIndexOf('__');
  if (cut < 0) return { problem: 'is not named <model>__<case>.nii.gz' };
  const model = stem.slice(0, cut);
  const caseId = stem.slice(cut + 2);
  if (model.endsWith('_')) return { problem: 'has an extra underscore before the case; use exactly two: <model>__<case>.nii.gz' };
  if (!model.trim()) return { problem: 'has no model name before the "__"' };
  if (!caseIds.includes(caseId)) return { problem: 'names a case this run does not have' };
  return { model, caseId };
}

/**
 * The files of one mask import, by their number (1-based) in the pick: the
 * last file of each model and case is used, the others are said, and files
 * that cannot be used are skipped with their reason.
 */
export function planMaskImport(
  names: readonly string[],
  caseIds: readonly string[]
): { files: Array<{ file: number; model: string; caseId: string }>; notes: string[] } {
  const skipped: string[] = [];
  const byKey = new Map<string, { files: number[]; model: string; caseId: string }>();
  names.forEach((name, i) => {
    const p = parseMaskFileName(name, caseIds);
    if ('problem' in p) {
      skipped.push(`File ${i + 1} ${p.problem}; it was skipped.`);
      return;
    }
    const key = `${p.model}\u0000${p.caseId}`;
    const had = byKey.get(key);
    if (had) had.files.push(i + 1);
    else byKey.set(key, { files: [i + 1], ...p });
  });
  const files: Array<{ file: number; model: string; caseId: string }> = [];
  const notes = [...skipped];
  for (const g of byKey.values()) {
    const last = g.files[g.files.length - 1]!;
    files.push({ file: last, model: g.model, caseId: g.caseId });
    if (g.files.length > 1) {
      const list = g.files.length === 2 ? `${g.files[0]} and ${g.files[1]}` : `${g.files.slice(0, -1).join(', ')} and ${last}`;
      notes.push(`Files ${list} are ${g.files.length === 2 ? 'both' : 'all'} ${g.model} on case ${g.caseId}; file ${last}, the last, is used.`);
    }
  }
  files.sort((a, b) => a.file - b.file);
  return { files, notes };
}

/**
 * The label names of a run's models by every name a mask file may give them:
 * the Library name, the name and version, and the name the run recorded it
 * under (an ensemble's "(+mirror TTA)" included), with and without version.
 */
export function labelsByMaskName(
  models: ReadonlyArray<{ hash: string; name: string; version: string; labels: Record<number, string> }>,
  tiles: ReadonlyArray<{ modelHash: string; model: { name: string; version: string } }>
): Map<string, Record<number, string>> {
  const out = new Map<string, Record<number, string>>();
  for (const m of models) {
    out.set(m.name, m.labels);
    out.set(`${m.name} ${m.version}`, m.labels);
  }
  for (const t of tiles) {
    const m = models.find((x) => x.hash === t.modelHash);
    if (!m) continue;
    out.set(t.model.name, m.labels);
    out.set(`${t.model.name} ${t.model.version}`, m.labels);
  }
  return out;
}

/** Whole-liver and tumour Dice of an imported mask (on the case's grid) against the kept reference. */
export function importedMaskScores(
  reference: Uint32Array,
  image: Pick<ScalarVolume, 'dims' | 'affineRas'>,
  mask: Uint8Array,
  labels: Record<number, string>
): { liver: number; tumour?: number; liverLabels: number[] } {
  const ref = decodeRle(reference, mask.length);
  const groups = groupsForModelLabels(labels);
  const s = scoreLiverTumourCase(ref, mask, image.dims, affineSpacing(image.affineRas), groups, { surface: false });
  const tumour = s.segmentation.find((m) => m.label === 2)?.dice;
  return { liver: s.segmentation.find((m) => m.label === 1)!.dice, ...(tumour !== undefined ? { tumour } : {}), liverLabels: groups[0]!.predMembers };
}


/* Drawing */

/** Chebyshev erosion by `r` pixels (outside the image counts as outside): running minimum over rows, then columns. */
function erode(inside: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  // Distance to the nearest outside pixel along a row (capped), both ways.
  const run = new Int32Array(Math.max(w, h));
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let n = 0;
    for (let x = 0; x < w; x++) run[x] = n = inside[row + x] ? n + 1 : 0;
    n = 0;
    for (let x = w - 1; x >= 0; x--) {
      n = inside[row + x] ? n + 1 : 0;
      tmp[row + x] = Math.min(run[x]!, n) > r ? 1 : 0;
    }
  }
  for (let x = 0; x < w; x++) {
    let n = 0;
    for (let y = 0; y < h; y++) run[y] = n = tmp[y * w + x] ? n + 1 : 0;
    n = 0;
    for (let y = h - 1; y >= 0; y--) {
      n = tmp[y * w + x] ? n + 1 : 0;
      out[y * w + x] = Math.min(run[y]!, n) > r ? 1 : 0;
    }
  }
  return out;
}

const PRED_RGB = [42, 120, 214];
const LIVER_RGB = [235, 104, 52];
const TUMOUR_RGB = [250, 204, 21];

/**
 * RGBA pixels of a tile: the CT, the prediction as a translucent blue fill,
 * the reference liver (liver and tumour) as an orange outline and the tumour
 * as a yellow one, `outline` pixels thick.
 */
export function composeTile(ct: Uint8Array, reference: Uint8Array, prediction: Uint8Array | null, width: number, height: number, outline = 1): Uint8ClampedArray<ArrayBuffer> {
  const n = width * height;
  const out = new Uint8ClampedArray(new ArrayBuffer(n * 4));
  const liver = new Uint8Array(n);
  const tumour = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    liver[i] = reference[i] ? 1 : 0;
    tumour[i] = reference[i] === 2 ? 1 : 0;
  }
  // The edge: inside, but not inside the erosion by `outline` pixels.
  const liverCore = erode(liver, width, height, outline);
  const tumourCore = erode(tumour, width, height, outline);
  for (let i = 0; i < n; i++) {
    let r = ct[i]!;
    let g = r;
    let b = r;
    if (prediction && prediction[i]) {
      r = 0.55 * r + 0.45 * PRED_RGB[0]!;
      g = 0.55 * g + 0.45 * PRED_RGB[1]!;
      b = 0.55 * b + 0.45 * PRED_RGB[2]!;
    }
    if (tumour[i] && !tumourCore[i]) [r, g, b] = TUMOUR_RGB as [number, number, number];
    else if (liver[i] && !liverCore[i]) [r, g, b] = LIVER_RGB as [number, number, number];
    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = b;
    out[i * 4 + 3] = 255;
  }
  return out;
}
