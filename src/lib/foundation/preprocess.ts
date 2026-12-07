/**
 * Turn an `ImageItem` into model input values as declared by the manifest:
 *
 *  1. intensity → 0…255: 8-bit data as is; scalar data through the window
 *     (item window, else manifest window), else min-max over the image;
 *  2. channels: grey → replicated RGB; RGB → luminance (0.299, 0.587, 0.114) for
 *     one-channel models; alpha dropped;
 *  3. bilinear resize to `size` with half-pixel centres (PyTorch align_corners=False,
 *     no antialiasing); with `resize.shortestEdge`, the image is first scaled so its
 *     shorter side has that length (longer side int(edge · long / short)) and `size` is
 *     cropped from the centre (offset floor((resized − size) / 2)), in one resampling pass;
 *  4. v · rescale, then (v − mean_c) / std_c;
 *  5. NCHW planes or NHWC interleaved.
 */

import type { ImageItem } from './image-source';
import type { ImagePreprocess, ImageInputSpec, ImageSequenceInputSpec } from './manifest';

function to8bitRange(item: ImageItem, pre: ImagePreprocess): Float32Array {
  const { data } = item;
  const out = new Float32Array(data.length);
  const is8 = data instanceof Uint8Array || data instanceof Uint8ClampedArray;
  const win = item.window ?? (is8 ? undefined : pre.window);
  if (is8 && !item.window) {
    for (let i = 0; i < data.length; i++) out[i] = data[i]!;
    return out;
  }
  if (win) {
    const lo = win.level - win.width / 2;
    for (let i = 0; i < data.length; i++) out[i] = Math.min(1, Math.max(0, (data[i]! - lo) / win.width)) * 255;
    return out;
  }
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < data.length; i++) {
    const v = data[i]!;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const span = max - min;
  for (let i = 0; i < data.length; i++) out[i] = span > 0 ? ((data[i]! - min) / span) * 255 : 0;
  return out;
}

/** Planar [C][H][W] float image with the target channel count, at source size. */
function toPlanes(item: ImageItem, pre: ImagePreprocess): Float32Array[] {
  const n = item.width * item.height;
  if (item.data.length !== n * item.channels) {
    throw new Error(
      `${item.name}: ${item.data.length} values for ${item.width}×${item.height}×${item.channels}, expected ${n * item.channels}.`,
    );
  }
  const v = to8bitRange(item, pre);
  const src: Float32Array[] = [];
  if (item.channels === 1) {
    src.push(v);
  } else {
    for (let c = 0; c < 3; c++) {
      const p = new Float32Array(n);
      for (let i = 0; i < n; i++) p[i] = v[i * item.channels + c]!;
      src.push(p);
    }
  }
  if (pre.channels === 3) return src.length === 3 ? src : [src[0]!, src[0]!, src[0]!];
  if (src.length === 1) return src;
  const g = new Float32Array(n);
  for (let i = 0; i < n; i++) g[i] = 0.299 * src[0]![i]! + 0.587 * src[1]![i]! + 0.114 * src[2]![i]!;
  return [g];
}

/** Output geometry: the image is resized to rw × rh and the window (left, top, ow × oh) is kept. */
interface Resample {
  rw: number;
  rh: number;
  left: number;
  top: number;
  ow: number;
  oh: number;
}

function geometry(w: number, h: number, pre: ImagePreprocess): Resample {
  const [oh, ow] = pre.size;
  const edge = pre.resize?.shortestEdge;
  if (!edge) return { rw: ow, rh: oh, left: 0, top: 0, ow, oh };
  const [rh, rw] = h <= w ? [edge, Math.trunc((edge * w) / h)] : [Math.trunc((edge * h) / w), edge];
  return { rw, rh, left: Math.floor((rw - ow) / 2), top: Math.floor((rh - oh) / 2), ow, oh };
}

function resizePlane(p: Float32Array, w: number, h: number, g: Resample): Float32Array {
  const { rw, rh, left, top, ow, oh } = g;
  if (w === ow && h === oh && rw === ow && rh === oh) return p;
  const out = new Float32Array(ow * oh);
  const sx = w / rw;
  const sy = h / rh;
  for (let y = 0; y < oh; y++) {
    const fy = Math.min(h - 1, Math.max(0, (y + top + 0.5) * sy - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(h - 1, y0 + 1);
    const wy = fy - y0;
    for (let x = 0; x < ow; x++) {
      const fx = Math.min(w - 1, Math.max(0, (x + left + 0.5) * sx - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(w - 1, x0 + 1);
      const wx = fx - x0;
      const top = p[y0 * w + x0]! * (1 - wx) + p[y0 * w + x1]! * wx;
      const bot = p[y1 * w + x0]! * (1 - wx) + p[y1 * w + x1]! * wx;
      out[y * ow + x] = top * (1 - wy) + bot * wy;
    }
  }
  return out;
}

function normalisedPlanes(item: ImageItem, pre: ImagePreprocess): Float32Array[] {
  const g = geometry(item.width, item.height, pre);
  const { ow, oh } = g;
  return toPlanes(item, pre).map((p, c) => {
    const r = resizePlane(p, item.width, item.height, g);
    const out = new Float32Array(ow * oh);
    for (let i = 0; i < out.length; i++) out[i] = (r[i]! * pre.rescale - pre.mean[c]!) / pre.std[c]!;
    return out;
  });
}

/** One image as model input values (C·H·W, in the manifest layout). */
export function imageToTensor(item: ImageItem, spec: ImageInputSpec | ImageSequenceInputSpec): Float32Array {
  const planes = normalisedPlanes(item, spec);
  const hw = spec.size[0] * spec.size[1];
  const out = new Float32Array(planes.length * hw);
  if (spec.layout === 'NHWC') {
    for (let i = 0; i < hw; i++) for (let c = 0; c < planes.length; c++) out[i * planes.length + c] = planes[c]![i]!;
  } else {
    planes.forEach((p, c) => out.set(p, c * hw));
  }
  return out;
}

export interface TensorData {
  data: Float32Array;
  dims: number[];
}

/** A batch of images, [N, C, H, W] or [N, H, W, C]. */
export function batchTensor(items: readonly ImageItem[], spec: ImageInputSpec): TensorData {
  const [h, w] = spec.size;
  const per = spec.channels * h * w;
  const data = new Float32Array(items.length * per);
  items.forEach((it, i) => data.set(imageToTensor(it, spec), i * per));
  const dims = spec.layout === 'NHWC' ? [items.length, h, w, spec.channels] : [items.length, spec.channels, h, w];
  return { data, dims };
}

/**
 * Still images for a video encoder, [N, T, C, H, W]: each image repeated over the
 * `frames` frames of the input spec.
 */
export function repeatedFrameBatch(items: readonly ImageItem[], spec: ImageSequenceInputSpec): TensorData {
  const [h, w] = spec.size;
  const per = spec.channels * h * w;
  const data = new Float32Array(items.length * spec.frames * per);
  items.forEach((it, i) => {
    const frame = imageToTensor(it, spec);
    for (let f = 0; f < spec.frames; f++) data.set(frame, (i * spec.frames + f) * per);
  });
  return { data, dims: [items.length, spec.frames, spec.channels, h, w] };
}

/** A clip of frames, [1, T, C, H, W]. T must be a multiple of the tubelet size. */
export function clipTensor(frames: readonly ImageItem[], spec: ImageSequenceInputSpec): TensorData {
  if (frames.length === 0 || frames.length % spec.tubeletSize !== 0) {
    throw new Error(`A clip needs a multiple of the tubelet size (${spec.tubeletSize}) frames, got ${frames.length}.`);
  }
  const [h, w] = spec.size;
  const per = spec.channels * h * w;
  const data = new Float32Array(frames.length * per);
  frames.forEach((f, i) => data.set(imageToTensor(f, spec), i * per));
  return { data, dims: [1, frames.length, spec.channels, h, w] };
}

/**
 * 8-bit RGB pixels of an item at its own size (window / min-max applied, grey
 * replicated, alpha dropped), for runtimes that do their own resizing and
 * normalisation (Transformers.js processors).
 */
export function toRgb8(item: ImageItem, window?: { level: number; width: number }): Uint8ClampedArray {
  const pre: ImagePreprocess = {
    name: 'rgb8',
    size: [item.height, item.width],
    channels: 3,
    rescale: 1,
    mean: [0, 0, 0],
    std: [1, 1, 1],
    ...(window ? { window } : {}),
  };
  const planes = toPlanes(item, pre);
  const n = item.width * item.height;
  const out = new Uint8ClampedArray(n * 3);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) out[i * 3 + c] = Math.round(planes[c]![i]!);
  return out;
}
