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
//   instance-segmentation  SOLO-family instances: masks at the model µm/px,
//                  boxes at level 0, merged where patches overlap, drawn as outlines
//   detection      (x, y, score, class) rows, collected as points; with a
//                  "decoder" (RF-DETR): boxes, taken to level 0, merged where
//                  patches overlap and drawn as outlines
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
import { decodeDetr, findDetrOutputs } from '../boxes/detr';
import { activationOf } from '../boxes/manifest';
import { inputTransform } from '../boxes/preprocess';
import { tileBoxes } from '../boxes/coords';
import { mergeTileBoxes, type TileBoxes } from '../boxes/merge';
import { maskRle } from '../boxes/coords';
import { decodeSolo } from '../instances/solo';
import { runStainNorm } from './baseline/stain-run';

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
  /** Every output of the model by name: box detectors give two (boxes and class scores). */
  runPatchOutputs?(input: Float32Array, dims: [1, 3, number, number]): Promise<Record<string, PatchOutput>>;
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
  | 'instances'
  | 'stainNormalization'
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
  if (kind === 'detection' || kind === 'instance-segmentation') buffer.fill(DETECTION_EMPTY);
  const heatSum = kind === 'heatmap' ? new Float32Array(resultW * resultH) : null;
  const heatCount = kind === 'heatmap' ? new Uint16Array(resultW * resultH) : null;
  const patches: NonNullable<PathologyRunOutput['patches']> = [];
  const out0 = manifest.output;
  const detector = out0.type === 'detection' && 'decoder' in out0 ? out0 : null;
  const tiles: TileBoxes<ReturnType<typeof tileBoxes>[number]>[] = [];
  let names: { boxes: string; logits: string } | null = null;
  const segmenter = out0.type === 'instance-segmentation' ? out0 : null;
  /** An instance in result pixels (its mask) and level 0 (its box). */
  interface TileInstance {
    shape: { kind: 'box2d'; x0: number; y0: number; x1: number; y1: number };
    labelIndex: number;
    score: number;
    rx: number;
    ry: number;
    w: number;
    h: number;
    mask: Uint8Array;
  }
  const instanceTiles: TileBoxes<TileInstance>[] = [];
  // Stain normalisation (#391): fitted once on the region, applied to every patch.
  const stain = manifest.stainNormalization ? await runStainNorm(loader, roi, manifest.stainNormalization) : null;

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
      stain?.apply(tile.rgba);
      if (segmenter) {
        // An instance segmenter: the patch is the model's input; instances are merged below by their boxes.
        if (!args.runPatchOutputs) throw new Error('This run cannot read an instance segmenter\'s outputs.');
        const outs = await args.runPatchOutputs(preprocessPatch(tile.rgba, pw, ph, manifest), [1, 3, ph, pw]);
        const t = inputTransform({ width: pw, height: ph }, { width: pw, height: ph }, 'fit');
        const found = decodeSolo(outs, segmenter, t).filter((d) => segmenter.labels[d.label] !== undefined && d.mask.length > 0);
        instanceTiles.push({
          tile: { x0: srcX, y0: srcY, x1: srcX + pw / scaleX, y1: srcY + ph / scaleY },
          boxes: found.map((d) => ({
            shape: { kind: 'box2d', x0: srcX + d.x0 / scaleX, y0: srcY + d.y0 / scaleY, x1: srcX + d.x1 / scaleX, y1: srcY + d.y1 / scaleY },
            labelIndex: d.label,
            score: d.score,
            rx: dstX + d.x0,
            ry: dstY + d.y0,
            w: d.x1 - d.x0,
            h: d.y1 - d.y0,
            mask: d.mask,
          })),
        });
        done++;
        args.onProgress?.(done, total);
        continue;
      }
      if (detector) {
        // A box detector: the patch is the model's input; boxes go to level 0 and are merged below.
        if (!args.runPatchOutputs) throw new Error('This run cannot read a box detector\'s outputs.');
        const outs = await args.runPatchOutputs(preprocessPatch(tile.rgba, pw, ph, manifest), [1, 3, ph, pw]);
        names ??= findDetrOutputs(outs, detector.outputs);
        const t = inputTransform({ width: pw, height: ph }, { width: pw, height: ph }, 'stretch');
        const spec = { activation: activationOf(detector.decoder), scoreThreshold: detector.scoreThreshold, topK: detector.topK };
        const decoded = decodeDetr(outs[names.boxes]!, outs[names.logits]!, spec, t);
        tiles.push({
          tile: { x0: srcX, y0: srcY, x1: srcX + pw / scaleX, y1: srcY + ph / scaleY },
          boxes: tileBoxes(decoded, { x: srcX, y: srcY, scale: scaleX, scaleY }, detector.labels),
        });
        done++;
        args.onProgress?.(done, total);
        continue;
      }
      const out = await args.runPatch(preprocessPatch(tile.rgba, pw, ph, manifest), [1, 3, ph, pw]);

      if (kind === 'segmentation') {
        stitchArgmax(out, buffer, resultW, resultH, dstX, dstY, pw, ph);
      } else if (kind === 'heatmap') {
        stitchHeatmap(out, activation, heatSum!, heatCount!, resultW, resultH, dstX, dstY, pw, ph);
      } else if (kind === 'classification') {
        const { label, score } = classify(out.data, activation);
        const probs = classProbabilities(out.data, activation);
        patches.push({ x: srcX, y: srcY, width: pw / scaleX, height: ph / scaleY, label, score, ...(probs ? { probs } : {}) });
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

  // One result pixel, in level-0 pixels: how close to a patch edge a box counts as cut.
  const seamTol = Math.max(1 / scaleX, 1 / scaleY);
  if (detector) {
    const region = { x0: roi.x, y0: roi.y, x1: roi.x + roi.width, y1: roi.y + roi.height };
    for (const b of mergeTileBoxes(tiles, region, detector.mergeOverlap, seamTol)) {
      const s = b.shape;
      // Only boxes centred inside the region run (the last patches reach past it).
      const cx = (s.x0 + s.x1) / 2;
      const cy = (s.y0 + s.y1) / 2;
      if (cx < region.x0 || cy < region.y0 || cx >= region.x1 || cy >= region.y1) continue;
      patches.push({ x: s.x0, y: s.y0, width: s.x1 - s.x0, height: s.y1 - s.y0, label: b.labelIndex, score: b.score });
      outlineRect(buffer, resultW, resultH, (s.x0 - roi.x) * scaleX, (s.y0 - roi.y) * scaleY, (s.x1 - roi.x) * scaleX, (s.y1 - roi.y) * scaleY, Math.min(DETECTION_EMPTY - 1, b.labelIndex));
    }
  }

  const instances: NonNullable<PathologyRunOutput['instances']> = [];
  if (segmenter) {
    const region = { x0: roi.x, y0: roi.y, x1: roi.x + roi.width, y1: roi.y + roi.height };
    for (const b of mergeTileBoxes(instanceTiles, region, segmenter.mergeOverlap, seamTol)) {
      const s = b.shape;
      const cx = (s.x0 + s.x1) / 2;
      const cy = (s.y0 + s.y1) / 2;
      if (cx < region.x0 || cy < region.y0 || cx >= region.x1 || cy >= region.y1) continue;
      patches.push({ x: s.x0, y: s.y0, width: s.x1 - s.x0, height: s.y1 - s.y0, label: b.labelIndex, score: b.score });
      instances.push({ ...s, label: b.labelIndex, score: b.score, mask: { width: b.w, height: b.h, counts: maskRle(b.mask, b.w, b.h) } });
      outlineMask(buffer, resultW, resultH, b.rx, b.ry, b.w, b.h, b.mask, Math.min(DETECTION_EMPTY - 1, b.labelIndex));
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
    ...(segmenter ? { instances } : {}),
    ...(stain ? { stainNormalization: stain.record } : {}),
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

/** The outline of a mask (its pixels next to a pixel outside it), at (`x`, `y`) of the buffer, clipped. */
function outlineMask(buf: Uint8Array, outW: number, outH: number, x: number, y: number, w: number, h: number, mask: Uint8Array, value: number): void {
  const at = (xx: number, yy: number) => xx >= 0 && yy >= 0 && xx < w && yy < h && mask[yy * w + xx] === 1;
  for (let yy = 0; yy < h; yy++) {
    for (let xx = 0; xx < w; xx++) {
      if (!at(xx, yy)) continue;
      if (at(xx - 1, yy) && at(xx + 1, yy) && at(xx, yy - 1) && at(xx, yy + 1)) continue;
      const ox = x + xx;
      const oy = y + yy;
      if (ox >= 0 && oy >= 0 && ox < outW && oy < outH) buf[oy * outW + ox] = value;
    }
  }
}

/** A 2 px outline of a box (result pixels), clipped to the buffer. */
function outlineRect(buf: Uint8Array, outW: number, outH: number, x0: number, y0: number, x1: number, y1: number, value: number): void {
  const l = Math.max(0, Math.floor(x0));
  const t = Math.max(0, Math.floor(y0));
  const r = Math.min(outW, Math.ceil(x1));
  const b = Math.min(outH, Math.ceil(y1));
  if (r <= l || b <= t) return;
  const line = 2;
  fillRect(buf, outW, outH, l, t, r - l, Math.min(line, b - t), value);
  fillRect(buf, outW, outH, l, Math.max(t, b - line), r - l, Math.min(line, b - t), value);
  fillRect(buf, outW, outH, l, t, Math.min(line, r - l), b - t, value);
  fillRect(buf, outW, outH, Math.max(l, r - line), t, Math.min(line, r - l), b - t, value);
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

/**
 * Every class's probability, when the activation gives a distribution: the
 * softmax over the outputs, or [1 - p, p] for a single sigmoid / probability
 * output. Independent sigmoids over several outputs are not a distribution:
 * none then.
 */
export function classProbabilities(values: Float32Array, activation: PathologyActivation): number[] | undefined {
  if (values.length === 1) {
    if (activation === 'softmax') return undefined;
    const v = values[0] as number;
    const p = clamp01(activation === 'sigmoid' ? sigmoid(v) : v);
    return [1 - p, p];
  }
  if (activation !== 'softmax') return undefined;
  let max = -Infinity;
  for (const v of values) max = Math.max(max, v);
  let denom = 0;
  for (const v of values) denom += Math.exp(v - max);
  return Array.from(values, (v) => Math.exp(v - max) / denom);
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
