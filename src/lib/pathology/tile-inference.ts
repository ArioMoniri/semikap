// Patch-based inference over a slide region. Runtime-agnostic: the caller
// supplies the tile loader and a `runPatch` function (ONNX Runtime in the
// worker, a stub in tests).
//
// The ROI is walked in `stride` steps at the manifest's MPP, each axis
// resampled by the slide's own resolution on that axis (#282). Each patch is
// read as the full `patch` footprint (the part outside the slide is filled
// with the manifest's padColor, white by default, rather than stretched),
// run through the model and stitched back:
//   segmentation   per-pixel argmax, later patches overwrite overlaps
//   heatmap        positive-class (last channel) probability per pixel,
//                  averaged where patches overlap
//   classification one (label, probability) per patch, also painted
//   detection      (x, y, score, class) rows, collected as points
// Probabilities come from the manifest's `activation` (see activationFor).

import type {
  MppPair,
  PathologyActivation,
  PathologyManifest,
  PathologyROI,
  PathologyRunOutput,
  TileLoader,
} from '../../types';
import { DETECTION_EMPTY, parseHex, transparentLabelFor } from './overlay';

/** Largest result buffer on either axis. */
const MAX_RESULT_SIDE = 16384;

export interface PatchOutput {
  data: Float32Array;
  dims: readonly number[];
}

export interface TileInferenceArgs {
  loader: Pick<TileLoader, 'readRegion'>;
  manifest: PathologyManifest;
  roi: PathologyROI;
  /** Microns per pixel of the slide at level 0, on each axis. A number
   *  means square pixels. */
  slideMpp: number | MppPair;
  runPatch(input: Float32Array, dims: [1, 3, number, number]): Promise<PatchOutput>;
  onProgress?(done: number, total: number): void;
}

export type TileInferenceResult = Required<Pick<PathologyRunOutput, 'slideMpp'>> &
  Pick<
  PathologyRunOutput,
  | 'kind'
  | 'roi'
  | 'mpp'
  | 'resultWidth'
  | 'resultHeight'
  | 'buffer'
  | 'patches'
  | 'transparentLabel'
>;

/** The manifest's activation, or the default for its output kind:
 *  softmax for classification, none (already probabilities) otherwise. */
export function activationFor(
  manifest: Pick<PathologyManifest, 'activation' | 'output'>
): PathologyActivation {
  return manifest.activation ?? (manifest.output.type === 'classification' ? 'softmax' : 'none');
}

export async function runTileInference(args: TileInferenceArgs): Promise<TileInferenceResult> {
  const { manifest, roi, loader } = args;
  const slideMpp: MppPair =
    typeof args.slideMpp === 'number' ? { x: args.slideMpp, y: args.slideMpp } : { ...args.slideMpp };
  // Result pixels per level-0 pixel, on each axis.
  const scaleX = slideMpp.x / manifest.mpp;
  const scaleY = slideMpp.y / manifest.mpp;
  const resultW = Math.max(1, Math.round(roi.width * scaleX));
  const resultH = Math.max(1, Math.round(roi.height * scaleY));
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
  const activation = activationFor(manifest);
  const pad = parseHex(manifest.padColor ?? '#ffffff');
  // Detections are also painted as small markers so they show on the overlay.
  const buffer = new Uint8Array(resultW * resultH);
  if (kind === 'detection') buffer.fill(DETECTION_EMPTY);
  const heatSum = kind === 'heatmap' ? new Float32Array(resultW * resultH) : null;
  const heatCount = kind === 'heatmap' ? new Uint16Array(resultW * resultH) : null;
  const patches: NonNullable<PathologyRunOutput['patches']> = [];

  let done = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      // Patch origin in result pixels, and its footprint at level 0.
      const dstX = c * sw;
      const dstY = r * sh;
      const srcX = roi.x + dstX / scaleX;
      const srcY = roi.y + dstY / scaleY;
      const tile = await loader.readRegion(srcX, srcY, pw / scaleX, ph / scaleY, pw, ph);
      flattenOnto(tile.rgba, pad);
      const out = await args.runPatch(preprocessPatch(tile.rgba, pw, ph, manifest), [1, 3, ph, pw]);

      if (kind === 'segmentation') {
        stitchArgmax(out, buffer, resultW, resultH, dstX, dstY, pw, ph);
      } else if (kind === 'heatmap') {
        stitchHeatmap(out, activation, heatSum!, heatCount!, resultW, resultH, dstX, dstY, pw, ph);
      } else if (kind === 'classification') {
        const { label, score } = classify(out.data, activation);
        patches.push({ x: srcX, y: srcY, width: pw / scaleX, height: ph / scaleY, label, score });
        fillRect(buffer, resultW, resultH, dstX, dstY, pw, ph, label);
      } else {
        const stride = out.dims[out.dims.length - 1] ?? 0;
        if (stride >= 3) {
          for (let i = 0; i + 2 < out.data.length; i += stride) {
            const px = out.data[i] as number;
            const py = out.data[i + 1] as number;
            const label = stride >= 4 ? Math.round(out.data[i + 3] as number) : -1;
            // Unlabelled detections paint as class 0; 255 means empty.
            patches.push({
              x: srcX + px / scaleX,
              y: srcY + py / scaleY,
              width: 1,
              height: 1,
              label,
              score: out.data[i + 2] as number,
            });
            const mark = Math.min(DETECTION_EMPTY - 1, Math.max(0, label));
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
    slideMpp,
    resultWidth: resultW,
    resultHeight: resultH,
    buffer,
    transparentLabel: transparentLabelFor(manifest.output),
    ...(patches.length > 0 ? { patches } : {}),
  };
}

/** Composite RGBA over an opaque colour in place: pixels the loader left
 *  transparent (outside the slide) take the pad colour. */
function flattenOnto(rgba: Uint8ClampedArray, [r, g, b]: [number, number, number]): void {
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3] as number;
    if (a === 255) continue;
    const f = a / 255;
    rgba[i] = (rgba[i] as number) * f + r * (1 - f);
    rgba[i + 1] = (rgba[i + 1] as number) * f + g * (1 - f);
    rgba[i + 2] = (rgba[i + 2] as number) * f + b * (1 - f);
    rgba[i + 3] = 255;
  }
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

/** Heatmap: the probability of the last channel (the positive class) at
 *  each output pixel, [1, C, H, W]; or one value per patch, [1, C]. */
function stitchHeatmap(
  out: PatchOutput,
  activation: PathologyActivation,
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
  const C = spatial ? (spatial[1] as number) : out.data.length;
  const H = spatial ? (spatial[2] as number) : 1;
  const W = spatial ? (spatial[3] as number) : 1;
  if (activation === 'softmax' && C < 2) {
    throw new Error(SINGLE_SOFTMAX);
  }
  const plane = H * W;
  const probs = new Float32Array(plane);
  const channel = new Float32Array(C);
  for (let p = 0; p < plane; p++) {
    for (let c = 0; c < C; c++) channel[c] = out.data[c * plane + p] as number;
    probs[p] = positiveProbability(channel, activation);
  }
  for (let yy = 0; yy < ph; yy++) {
    const oy = dstY + yy;
    if (oy >= outH) break;
    const sy = Math.floor((yy * H) / ph);
    for (let xx = 0; xx < pw; xx++) {
      const ox = dstX + xx;
      if (ox >= outW) break;
      const v = probs[sy * W + Math.floor((xx * W) / pw)] as number;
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

const SINGLE_SOFTMAX =
  'The model has a single output, and softmax over one value is always 1. ' +
  'Set "activation": "sigmoid" (logit) or "none" (probability) in the manifest.';

function sigmoid(v: number): number {
  return 1 / (1 + Math.exp(-v));
}

/** Probability of the last channel under the activation. */
function positiveProbability(values: Float32Array, activation: PathologyActivation): number {
  const last = values[values.length - 1] as number;
  if (activation === 'sigmoid') return sigmoid(last);
  if (activation === 'none') return last;
  let max = -Infinity;
  for (const v of values) max = Math.max(max, v);
  let denom = 0;
  for (const v of values) denom += Math.exp(v - max);
  return Math.exp(last - max) / denom;
}

/** Patch label and its probability. A single sigmoid / probability output
 *  is binary: label 1 when p >= 0.5, else label 0 with 1 - p. */
function classify(
  values: Float32Array,
  activation: PathologyActivation
): { label: number; score: number } {
  if (values.length === 1) {
    if (activation === 'softmax') throw new Error(SINGLE_SOFTMAX);
    const v = values[0] as number;
    const p = activation === 'sigmoid' ? sigmoid(v) : v;
    return p >= 0.5 ? { label: 1, score: p } : { label: 0, score: 1 - p };
  }
  if (activation === 'softmax') return softmaxArgmax(values);
  let best = 0;
  for (let i = 1; i < values.length; i++) {
    if ((values[i] as number) > (values[best] as number)) best = i;
  }
  const v = values[best] as number;
  return { label: best, score: activation === 'sigmoid' ? sigmoid(v) : v };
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
