/**
 * Reading LyNSeC 1 patches (Lymphoma Nuclear Segmentation and
 * Classification, https://doi.org/10.5281/zenodo.8065174, CC BY 4.0): IHC
 * images (CD3, Ki-67, ERG) of 512 × 512 px at 40× with each nucleus's
 * outline and class (marker-positive or marker-negative), and scoring the
 * built-in nuclei baseline against them.
 *
 * Patch files, as written by scripts/fetch_lynsec_ihc.py (and the committed
 * crops in tests/fixtures/pathology-lynsec/): `<id>.rgb.gz` (RGB, 8 bits),
 * `<id>.inst.gz` (instance ids, 16-bit little-endian) and `meta.json` with
 * each instance's class (1 negative, 2 positive).
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { segmentNuclei, type NucleiResult, type NucleiSettings } from '../../src/lib/pathology/baseline/nuclei';

export interface LynsecPatch {
  id: number;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  inst: Uint16Array;
  /** Instance id → 1 (negative) or 2 (positive); 0 when the map gives none. */
  classes: Record<string, number>;
}

export interface LynsecMeta {
  id: number;
  width?: number;
  height?: number;
  classes: Record<string, number>;
}

export function readPatch(dir: string, m: LynsecMeta): LynsecPatch {
  const w = m.width ?? 512;
  const h = m.height ?? 512;
  const rgb = new Uint8Array(gunzipSync(readFileSync(`${dir}/${m.id}.rgb.gz`)));
  const ib = new Uint8Array(gunzipSync(readFileSync(`${dir}/${m.id}.inst.gz`)));
  const inst = new Uint16Array(ib.buffer, ib.byteOffset, ib.length / 2);
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = rgb[i * 3]!;
    rgba[i * 4 + 1] = rgb[i * 3 + 1]!;
    rgba[i * 4 + 2] = rgb[i * 3 + 2]!;
    rgba[i * 4 + 3] = 255;
  }
  return { id: m.id, width: w, height: h, rgba, inst, classes: m.classes };
}

export interface Tally {
  images: number;
  /** Nuclei matched one to one at IoU above 0.5. */
  tp: number;
  fp: number;
  fn: number;
  iouSum: number;
  /** Matched, counted cells by reference class and baseline call (bin 1+ or more). */
  pos: { tp: number; fn: number };
  neg: { tn: number; fp: number };
  /** Per image: the reference index (positive over positive and negative) and the baseline's (1+ or more over counted). */
  index: { ref: number; got: number }[];
}

export const emptyTally = (): Tally => ({ images: 0, tp: 0, fp: 0, fn: 0, iouSum: 0, pos: { tp: 0, fn: 0 }, neg: { tn: 0, fp: 0 }, index: [] });

/** Run the baseline on a patch (0.25 µm per pixel) and add it to the tally. */
export function scorePatch(p: LynsecPatch, settings: NucleiSettings, t: Tally): NucleiResult {
  const r = segmentNuclei({ rgba: p.rgba, width: p.width, height: p.height, mppX: 0.25, mppY: 0.25 }, settings);
  const gtArea = new Map<number, number>();
  const prArea = new Map<number, number>();
  const ov = new Map<number, number>();
  for (let i = 0; i < p.inst.length; i++) {
    const g = p.inst[i]!;
    const q = r.labels[i]!;
    if (g) gtArea.set(g, (gtArea.get(g) ?? 0) + 1);
    if (q) prArea.set(q, (prArea.get(q) ?? 0) + 1);
    if (g && q) ov.set(g * 65536 + q, (ov.get(g * 65536 + q) ?? 0) + 1);
  }
  let matched = 0;
  for (const [k, o] of ov) {
    const g = Math.floor(k / 65536);
    const q = k % 65536;
    const iou = o / (gtArea.get(g)! + prArea.get(q)! - o);
    if (iou <= 0.5) continue;
    matched++;
    t.iouSum += iou;
    const c = r.cells[q - 1]!;
    const cls = p.classes[String(g)];
    if (c.excluded) continue;
    if (cls === 2) {
      if (c.bin! >= 1) t.pos.tp++;
      else t.pos.fn++;
    } else if (cls === 1) {
      if (c.bin! >= 1) t.neg.fp++;
      else t.neg.tn++;
    }
  }
  t.images++;
  t.tp += matched;
  t.fp += prArea.size - matched;
  t.fn += gtArea.size - matched;
  const refPos = Object.values(p.classes).filter((c) => c === 2).length;
  const refNeg = Object.values(p.classes).filter((c) => c === 1).length;
  const counted = r.cells.filter((c) => !c.excluded);
  t.index.push({ ref: refPos / Math.max(1, refPos + refNeg), got: counted.filter((c) => c.bin! >= 1).length / Math.max(1, counted.length) });
  return r;
}

export function summary(t: Tally) {
  const precision = t.tp / (t.tp + t.fp);
  const recall = t.tp / (t.tp + t.fn);
  const n = t.index.length;
  const mr = t.index.reduce((a, x) => a + x.ref, 0) / n;
  const mg = t.index.reduce((a, x) => a + x.got, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (const x of t.index) {
    sxy += (x.ref - mr) * (x.got - mg);
    sxx += (x.ref - mr) ** 2;
    syy += (x.got - mg) ** 2;
  }
  return {
    images: t.images,
    precision,
    recall,
    f1: (2 * precision * recall) / (precision + recall),
    meanIou: t.iouSum / t.tp,
    sensitivity: t.pos.tp / (t.pos.tp + t.pos.fn),
    specificity: t.neg.tn / (t.neg.tn + t.neg.fp),
    indexMae: t.index.reduce((a, x) => a + Math.abs(x.ref - x.got), 0) / n,
    indexBias: mg - mr,
    indexR: sxy / Math.sqrt(sxx * syy),
  };
}
