/**
 * Where a model is unsure, from its own probabilities (issue #374), and the
 * regions most worth a look.
 *
 * Measures, each 0 (certain) to 1 (as unsure as it can be):
 *   least confidence   (1 − p_max) · C / (C − 1)
 *   margin             1 − (p_1 − p_2), the two largest probabilities
 *   entropy            −Σ p log p / log C
 * A heatmap's pixel is a binary probability p (C = 2); a classification patch
 * uses its class probabilities (kept by tile-inference since #374), or, for an
 * older result with its top probability only, least confidence from that.
 * Segmentation keeps no probabilities, so it has no confidence layer.
 */

import type { PathologyROI, PathologyRunOutput } from '../../types';

export type UncertaintyMeasure = 'least-confidence' | 'margin' | 'entropy';

/** Overlay colour of a confidence layer's most uncertain value. */
export const UNCERTAINTY_COLOR = '#a855f7';

export const MEASURE_NAME: Record<UncertaintyMeasure, string> = {
  'least-confidence': 'least confidence',
  margin: 'margin',
  entropy: 'entropy',
};

/** Uncertainty of one probability vector (summing to 1). */
export function uncertainty(probs: readonly number[], measure: UncertaintyMeasure): number {
  const C = probs.length;
  if (C < 2) return 0;
  const sorted = [...probs].sort((a, b) => b - a);
  if (measure === 'least-confidence') return clamp01(((1 - sorted[0]!) * C) / (C - 1));
  if (measure === 'margin') return clamp01(1 - (sorted[0]! - sorted[1]!));
  let h = 0;
  for (const p of probs) if (p > 0) h -= p * Math.log(p);
  return clamp01(h / Math.log(C));
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

type RunGeometry = Pick<PathologyRunOutput, 'kind' | 'roi' | 'resultWidth' | 'resultHeight' | 'buffer' | 'patches' | 'transparentLabel'>;

/** Level-0 rectangle of a patch in result pixels of its run. */
function toResult(run: RunGeometry, r: PathologyROI) {
  const sx = run.resultWidth / run.roi.width;
  const sy = run.resultHeight / run.roi.height;
  const x0 = Math.max(0, Math.round((r.x - run.roi.x) * sx));
  const y0 = Math.max(0, Math.round((r.y - run.roi.y) * sy));
  const x1 = Math.min(run.resultWidth, Math.round((r.x + r.width - run.roi.x) * sx));
  const y1 = Math.min(run.resultHeight, Math.round((r.y + r.height - run.roi.y) * sy));
  return { x0, y0, x1, y1 };
}

/** Per-patch uncertainty of a classification run, in patch order. */
export function patchUncertainty(run: RunGeometry, measure: UncertaintyMeasure, classes: number): number[] {
  return (run.patches ?? []).map((p) => {
    if (p.probs && p.probs.length >= 2) return uncertainty(p.probs, measure);
    // Top probability only: least confidence over the classes the model has.
    const C = Math.max(2, classes);
    return clamp01(((1 - p.score) * C) / (C - 1));
  });
}

/**
 * The confidence layer of a run: a heatmap of the same size and place, 255
 * where the model is most unsure. Pixels the run left clear stay clear.
 */
export function uncertaintyOutput(
  run: PathologyRunOutput,
  measure: UncertaintyMeasure,
  classes: number
): PathologyRunOutput {
  const buffer = new Uint8Array(run.resultWidth * run.resultHeight);
  if (run.kind === 'heatmap') {
    for (let i = 0; i < buffer.length; i++) {
      const v = run.buffer[i]!;
      if (v === 0 && run.transparentLabel === 0) continue;
      const p = v / 255;
      buffer[i] = Math.max(1, Math.round(uncertainty([1 - p, p], measure) * 255));
    }
  } else if (run.kind === 'classification') {
    const u = patchUncertainty(run, measure, classes);
    (run.patches ?? []).forEach((p, k) => {
      const { x0, y0, x1, y1 } = toResult(run, p);
      const v = Math.max(1, Math.round(u[k]! * 255));
      for (let y = y0; y < y1; y++) buffer.fill(v, y * run.resultWidth + x0, y * run.resultWidth + x1);
    });
  } else {
    throw new Error(`A ${run.kind} result keeps no class probabilities, so it has no confidence layer. Use a heatmap or classification model.`);
  }
  const { instances: _i, patches: _p, ...rest } = run;
  return { ...rest, kind: 'heatmap', buffer, transparentLabel: 0 };
}

export interface RegionScore {
  /** Level-0 rectangle. */
  rect: PathologyROI;
  /** 0 to 1: the mean over the region of what was ranked. */
  score: number;
}

export interface SuspiciousOptions {
  /** Rank by the model's positive score (heatmap value, or the chosen class's probability), or by uncertainty. */
  by: 'positive' | 'uncertainty';
  measure?: UncertaintyMeasure;
  /** For classification: the class whose probability is "positive" (default: the last). */
  positiveClass?: number;
  classes?: number;
  k?: number;
  /** Heatmap window, result pixels on a side (default 8). */
  window?: number;
  /** Keep only regions whose centre is tissue (e.g. a tissue model's run on the same slide). */
  inTissue?: (x: number, y: number) => boolean;
}

/**
 * The `k` regions to look at first, best first. Heatmap: windows of
 * `window` result pixels, scored by their mean, taken greedily so no two
 * chosen windows overlap. Classification: patches, by score.
 */
export function suspiciousRegions(run: PathologyRunOutput, opts: SuspiciousOptions): RegionScore[] {
  const k = opts.k ?? 10;
  const measure = opts.measure ?? 'entropy';
  const keep = (r: PathologyROI) => !opts.inTissue || opts.inTissue(r.x + r.width / 2, r.y + r.height / 2);
  if (run.kind === 'classification') {
    let C = opts.classes ?? 2;
    if (opts.classes === undefined) for (const p of run.patches ?? []) C = Math.max(C, p.probs?.length ?? p.label + 1);
    const u = opts.by === 'uncertainty' ? patchUncertainty(run, measure, C) : null;
    const pos = opts.positiveClass ?? C - 1;
    const scored = (run.patches ?? []).map((p, i) => ({
      rect: { x: p.x, y: p.y, width: p.width, height: p.height },
      score: u ? u[i]! : (p.probs?.[pos] ?? (p.label === pos ? p.score : 1 - p.score)),
    }));
    return scored.filter((s) => keep(s.rect)).sort((a, b) => b.score - a.score).slice(0, k);
  }
  if (run.kind !== 'heatmap') throw new Error(`Regions are ranked on heatmap or classification results, not ${run.kind}.`);
  const w = Math.max(1, opts.window ?? 8);
  const W = run.resultWidth;
  const H = run.resultHeight;
  const cols = Math.ceil(W / w);
  const rows = Math.ceil(H / w);
  const sx = run.roi.width / W;
  const sy = run.roi.height / H;
  const cands: (RegionScore & { c: number; r: number })[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let sum = 0;
      let n = 0;
      for (let y = r * w; y < Math.min(H, (r + 1) * w); y++) {
        for (let x = c * w; x < Math.min(W, (c + 1) * w); x++) {
          const v = run.buffer[y * W + x]!;
          if (v === 0 && run.transparentLabel === 0) continue;
          const p = v / 255;
          sum += opts.by === 'uncertainty' ? uncertainty([1 - p, p], measure) : p;
          n++;
        }
      }
      if (n < (w * w) / 2) continue; // mostly clear (outside the run, or not embedded)
      const rect = { x: run.roi.x + c * w * sx, y: run.roi.y + r * w * sy, width: w * sx, height: w * sy };
      if (keep(rect)) cands.push({ rect, score: sum / n, c, r });
    }
  }
  cands.sort((a, b) => b.score - a.score || a.r - b.r || a.c - b.c);
  // Windows are a grid, so non-overlapping means distinct cells; neighbours are skipped too, for spread.
  const taken: { c: number; r: number }[] = [];
  const out: RegionScore[] = [];
  for (const x of cands) {
    if (out.length >= k) break;
    if (taken.some((t) => Math.abs(t.c - x.c) <= 1 && Math.abs(t.r - x.r) <= 1)) continue;
    taken.push(x);
    out.push({ rect: x.rect, score: x.score });
  }
  return out;
}
