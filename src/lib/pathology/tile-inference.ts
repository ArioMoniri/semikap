// Patch-based inference over a slide region. Runtime-agnostic: the caller
// supplies the tile loader and a `runPatch` function (ONNX Runtime in the
// worker, a stub in tests).
//
// The ROI is walked in `stride` steps at the manifest's MPP. Each patch is
// read as the full `patch` footprint (edge patches are padded by the
// loader rather than stretched), run through the model and stitched back:
//   segmentation   per-pixel argmax, later patches overwrite overlaps
//   heatmap        per-pixel probability, averaged where patches overlap
//   classification one softmax (label, score) per patch, also painted
//   detection      (x, y, score, class) rows, collected as points

import type { PathologyManifest, PathologyROI, PathologyRunOutput, TileLoader } from '../../types';

/** Largest result buffer on either axis. */
export const MAX_RESULT_SIDE = 16384;

export interface PatchOutput {
  data: Float32Array;
  dims: readonly number[];
}

export interface TileInferenceArgs {
  loader: Pick<TileLoader, 'readRegion'>;
  manifest: PathologyManifest;
  roi: PathologyROI;
  /** Microns per pixel of the slide at level 0. */
  slideMpp: number;
  runPatch(input: Float32Array, dims: [1, 3, number, number]): Promise<PatchOutput>;
  onProgress?(done: number, total: number): void;
}

export type TileInferenceResult = Pick<
  PathologyRunOutput,
  'kind' | 'roi' | 'mpp' | 'resultWidth' | 'resultHeight' | 'buffer' | 'patches'
>;

export async function runTileInference(args: TileInferenceArgs): Promise<TileInferenceResult> {
  const { manifest, roi, loader } = args;
  const scale = args.slideMpp / manifest.mpp;
  const resultW = Math.max(1, Math.round(roi.width * scale));
  const resultH = Math.max(1, Math.round(roi.height * scale));
  if (resultW > MAX_RESULT_SIDE || resultH > MAX_RESULT_SIDE) {
    throw new Error(
      `The result would be ${resultW} × ${resultH} px at the model's ${manifest.mpp} µm/px, ` +
        `over the ${MAX_RESULT_SIDE} px limit. Zoom in and run on the visible region instead.`
    );
  }

  const [pw, ph] = manifest.patch;
  const [sw, sh] = manifest.stride;
  const cols = Math.max(1, Math.ceil((resultW - pw) / sw) + 1);
  const rows = Math.max(1, Math.ceil((resultH - ph) / sh) + 1);
  const total = cols * rows;

  const kind = manifest.output.type;
  // Detections are also painted as small markers so they show on the overlay.
  const buffer = new Uint8Array(resultW * resultH);
  const heatSum = kind === 'heatmap' ? new Float32Array(resultW * resultH) : null;
  const heatCount = kind === 'heatmap' ? new Uint16Array(resultW * resultH) : null;
  const patches: NonNullable<PathologyRunOutput['patches']> = [];

  let done = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      // Patch origin in result pixels, and its footprint at level 0.
      const dstX = c * sw;
      const dstY = r * sh;
      const srcX = roi.x + dstX / scale;
      const srcY = roi.y + dstY / scale;
      const tile = await loader.readRegion(srcX, srcY, pw / scale, ph / scale, pw, ph);
      const out = await args.runPatch(preprocessPatch(tile.rgba, pw, ph, manifest), [1, 3, ph, pw]);

      if (kind === 'segmentation') {
        stitchArgmax(out, buffer, resultW, resultH, dstX, dstY, pw, ph);
      } else if (kind === 'heatmap') {
        stitchHeatmap(out, heatSum!, heatCount!, resultW, resultH, dstX, dstY, pw, ph);
      } else if (kind === 'classification') {
        const { label, score } = softmaxArgmax(out.data);
        patches.push({ x: srcX, y: srcY, width: pw / scale, height: ph / scale, label, score });
        fillRect(buffer, resultW, resultH, dstX, dstY, pw, ph, label);
      } else {
        const stride = out.dims[out.dims.length - 1] ?? 0;
        if (stride >= 3) {
          for (let i = 0; i + 2 < out.data.length; i += stride) {
            const px = out.data[i] as number;
            const py = out.data[i + 1] as number;
            const label = stride >= 4 ? Math.round(out.data[i + 3] as number) : -1;
            patches.push({
              x: srcX + px / scale,
              y: srcY + py / scale,
              width: 1,
              height: 1,
              label,
              score: out.data[i + 2] as number,
            });
            const mark = Math.min(255, Math.max(1, label));
            fillRect(
              buffer,
              resultW,
              resultH,
              Math.max(0, Math.round(dstX + px) - 2),
              Math.max(0, Math.round(dstY + py) - 2),
              5,
              5,
              mark
            );
          }
        }
      }
      done++;
      args.onProgress?.(done, total);
    }
  }

  if (heatSum && heatCount) {
    for (let i = 0; i < buffer.length; i++) {
      const n = heatCount[i] as number;
      if (n > 0) buffer[i] = Math.round(clamp01((heatSum[i] as number) / n) * 255);
    }
  }

  return {
    kind,
    roi,
    mpp: manifest.mpp,
    resultWidth: resultW,
    resultHeight: resultH,
    buffer,
    ...(patches.length > 0 ? { patches } : {}),
  };
}

/** RGBA HWC uint8 → CHW float32 in the manifest's channel order and
 *  normalisation. */
export function preprocessPatch(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  manifest: Pick<PathologyManifest, 'channelOrder' | 'normalization'>
): Float32Array {
  const npx = w * h;
  const out = new Float32Array(npx * 3);
  const norm = manifest.normalization;
  // Per-output-channel source channel (0 = R, 1 = G, 2 = B).
  const order = manifest.channelOrder === 'bgr' ? [2, 1, 0] : [0, 1, 2];
  for (let c = 0; c < 3; c++) {
    const src = order[c] as number;
    let sub = 0;
    let div = 1;
    if (norm.type === 'imagenet') {
      sub = norm.mean[src] as number;
      div = norm.std[src] as number;
    } else if (norm.type === 'minmax') {
      sub = norm.min;
      div = norm.max - norm.min;
    }
    const plane = c * npx;
    for (let i = 0; i < npx; i++) {
      out[plane + i] = ((rgba[i * 4 + src] as number) / 255 - sub) / div;
    }
  }
  return out;
}

function stitchArgmax(
  out: PatchOutput,
  result: Uint8Array,
  outW: number,
  outH: number,
  dstX: number,
  dstY: number,
  pw: number,
  ph: number
): void {
  if (out.dims.length !== 4) {
    throw new Error(
      `Segmentation output must be [1, classes, H, W]; got [${out.dims.join(', ')}].`
    );
  }
  const C = out.dims[1] as number;
  const H = out.dims[2] as number;
  const W = out.dims[3] as number;
  const plane = H * W;
  for (let yy = 0; yy < ph; yy++) {
    const oy = dstY + yy;
    if (oy >= outH) break;
    const sy = Math.floor((yy * H) / ph);
    for (let xx = 0; xx < pw; xx++) {
      const ox = dstX + xx;
      if (ox >= outW) break;
      const base = sy * W + Math.floor((xx * W) / pw);
      let best = 0;
      let bestVal = -Infinity;
      for (let c = 0; c < C; c++) {
        const v = out.data[c * plane + base] as number;
        if (v > bestVal) {
          bestVal = v;
          best = c;
        }
      }
      result[oy * outW + ox] = best;
    }
  }
}

function stitchHeatmap(
  out: PatchOutput,
  sum: Float32Array,
  count: Uint16Array,
  outW: number,
  outH: number,
  dstX: number,
  dstY: number,
  pw: number,
  ph: number
): void {
  const spatial = out.dims.length === 4 ? out.dims : null;
  const H = spatial ? (spatial[2] as number) : 1;
  const W = spatial ? (spatial[3] as number) : 1;
  // A non-spatial output is one probability for the whole patch.
  const patchScore = spatial ? 0 : (out.data[out.data.length - 1] as number);
  for (let yy = 0; yy < ph; yy++) {
    const oy = dstY + yy;
    if (oy >= outH) break;
    const sy = Math.floor((yy * H) / ph);
    for (let xx = 0; xx < pw; xx++) {
      const ox = dstX + xx;
      if (ox >= outW) break;
      const v = spatial ? (out.data[sy * W + Math.floor((xx * W) / pw)] as number) : patchScore;
      const i = oy * outW + ox;
      sum[i] = (sum[i] as number) + v;
      count[i] = (count[i] as number) + 1;
    }
  }
}

function fillRect(
  buf: Uint8Array,
  outW: number,
  outH: number,
  dstX: number,
  dstY: number,
  w: number,
  h: number,
  value: number
): void {
  for (let y = dstY; y < Math.min(outH, dstY + h); y++) {
    buf.fill(value, y * outW + dstX, y * outW + Math.min(outW, dstX + w));
  }
}

/** Index and softmax probability of the largest logit. */
export function softmaxArgmax(logits: Float32Array): { label: number; score: number } {
  let best = 0;
  let max = -Infinity;
  for (let i = 0; i < logits.length; i++) {
    if ((logits[i] as number) > max) {
      max = logits[i] as number;
      best = i;
    }
  }
  let denom = 0;
  for (let i = 0; i < logits.length; i++) denom += Math.exp((logits[i] as number) - max);
  return { label: best, score: 1 / denom };
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}
