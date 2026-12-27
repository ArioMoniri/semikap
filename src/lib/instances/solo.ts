/**
 * Decoding of SOLO-family instance segmentation outputs (SOLO, Decoupled
 * SOLO, SOLOv2) into instance masks on the image: the post-processing of
 * mmdetection 3.3.0 (SOLOHead, DecoupledSOLOHead, SOLOV2Head
 * `_predict_by_feat_single`, and `mask_matrix_nms`), in TypeScript.
 *
 * Two ONNX export layouts are read, and nothing else (docs/MODEL_LOADING.md §15):
 *
 *   raw-heads       what mmdetection 3.3.0's head gives in test mode, per level l
 *                   (scripts/build_solo_reference.py exports it):
 *     solo            mask_preds_l   [1, S_l², h, w]  mask probabilities (sigmoid, at 1/4 of the input)
 *                     cls_preds_l    [1, C, S_l, S_l] class probabilities, local maxima kept
 *     decoupled-solo  mask_preds_x_l [1, S_l, h, w], mask_preds_y_l [1, S_l, h, w], cls_preds_l as solo
 *     solov2          kernel_preds_l [1, E, S_l, S_l] dynamic 1 × 1 kernels
 *                     cls_preds_l    [1, C, S_l, S_l] class logits (sigmoid and local maxima here)
 *                     mask_feats     [1, E, h, w]     the unified mask features
 *   post-processed  the graph did the post-processing:
 *                     masks  [1, N, H, W] mask probabilities at the model input size
 *                     scores [1, N], labels [1, N]
 *
 * Steps (raw heads): candidates are grid cells × classes scoring above
 * `scoreThreshold`; each candidate's mask is its grid mask (SOLO), the product
 * of its column's x mask and its row's y mask (Decoupled SOLO), or the sigmoid
 * of its kernel convolved with the mask features (SOLOv2). Masks over
 * `maskThreshold` smaller than their level's stride are dropped; scores are
 * multiplied by the mean probability inside the mask ("maskness"); then Matrix
 * NMS (or the original greedy mask NMS); the masks kept are resized to the
 * input, the padding cut off, resized to the image and thresholded. Pure.
 */
import type { InputTransform } from '../boxes/preprocess';

export type SoloDecoder = 'solo' | 'decoupled-solo' | 'solov2';

export interface SoloTensor {
  data: Float32Array | Float64Array | BigInt64Array | Int32Array;
  dims: readonly number[];
}

export type InstanceNms =
  | { type: 'matrix'; kernel: 'gaussian' | 'linear'; sigma: number; preTopK: number; filterThreshold: number }
  | { type: 'mask'; iou: number; preTopK: number };

export interface SoloDecodeSpec {
  decoder: SoloDecoder;
  export: 'raw-heads' | 'post-processed';
  scoreThreshold: number;
  maskThreshold: number;
  maxInstances: number;
  nms: InstanceNms;
  /** Grid sizes per level (raw heads), mmdetection's default [40, 36, 24, 16, 12]. */
  grids: readonly number[];
  /** Stride per level (raw heads), mmdetection's default [8, 8, 16, 32, 32]. */
  strides: readonly number[];
}

/** One instance: its class, score and mask, the mask cropped to its box (pixels of the image, top-left corner origin). */
export interface DecodedInstance {
  label: number;
  score: number;
  /** The box of the mask: x0 < x1, y0 < y1, pixel edges. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** 1 inside, row by row, (x1 - x0) × (y1 - y0). */
  mask: Uint8Array;
}

/** Output names each layout needs, for the error that lists what the model has. */
export function soloOutputNames(spec: Pick<SoloDecodeSpec, 'decoder' | 'export' | 'grids'>): string[] {
  if (spec.export === 'post-processed') return ['masks', 'scores', 'labels'];
  const L = spec.grids.length;
  const lv = (p: string) => Array.from({ length: L }, (_, l) => `${p}_${l}`);
  if (spec.decoder === 'solo') return [...lv('mask_preds'), ...lv('cls_preds')];
  if (spec.decoder === 'decoupled-solo') return [...lv('mask_preds_x'), ...lv('mask_preds_y'), ...lv('cls_preds')];
  return [...lv('kernel_preds'), ...lv('cls_preds'), 'mask_feats'];
}

/** Check the model gives the outputs of the declared layout, with their shapes; say plainly what does not fit. */
export function checkSoloOutputs(outputs: Record<string, { dims: readonly number[] }>, spec: SoloDecodeSpec): void {
  const want = soloOutputNames(spec);
  const missing = want.filter((n) => !(n in outputs));
  if (missing.length) {
    throw new Error(
      `This model's outputs are not the ${spec.decoder} ${spec.export} layout the manifest declares: ` +
        `missing ${missing.slice(0, 4).join(', ')}${missing.length > 4 ? ', …' : ''}. Its outputs are: ${Object.keys(outputs).join(', ')}.`
    );
  }
  const dims = (n: string) => outputs[n]!.dims;
  const bad = (n: string, what: string) => new Error(`Output ${n} is [${dims(n).join(', ')}]; the ${spec.decoder} ${spec.export} layout needs ${what}.`);
  if (spec.export === 'post-processed') {
    const m = dims('masks');
    if (m.length !== 4 || m[0] !== 1) throw bad('masks', '[1, instances, height, width]');
    for (const n of ['scores', 'labels']) if (dims(n).length !== 2 || dims(n)[1] !== m[1]) throw bad(n, `[1, ${m[1]}]`);
    return;
  }
  let C = -1;
  let hw: readonly number[] | null = null;
  spec.grids.forEach((S, l) => {
    const c = dims(`cls_preds_${l}`);
    if (c.length !== 4 || c[0] !== 1 || c[2] !== S || c[3] !== S) throw bad(`cls_preds_${l}`, `[1, classes, ${S}, ${S}]`);
    if (C >= 0 && c[1] !== C) throw bad(`cls_preds_${l}`, `${C} classes, as level 0`);
    C = c[1]!;
    const masks =
      spec.decoder === 'solo' ? [[`mask_preds_${l}`, S * S]] : spec.decoder === 'decoupled-solo' ? [[`mask_preds_x_${l}`, S], [`mask_preds_y_${l}`, S]] : [];
    for (const [n, k] of masks as [string, number][]) {
      const d = dims(n);
      if (d.length !== 4 || d[0] !== 1 || d[1] !== k) throw bad(n, `[1, ${k}, height, width]`);
      if (hw && (d[2] !== hw[0] || d[3] !== hw[1])) throw bad(n, `the size of mask_preds level 0`);
      hw = [d[2]!, d[3]!];
    }
    if (spec.decoder === 'solov2') {
      const k = dims(`kernel_preds_${l}`);
      const f = dims('mask_feats');
      if (k.length !== 4 || k[0] !== 1 || k[2] !== S || k[3] !== S) throw bad(`kernel_preds_${l}`, `[1, kernel size, ${S}, ${S}]`);
      if (f.length !== 4 || f[0] !== 1) throw bad('mask_feats', '[1, channels, height, width]');
      if (k[1] !== f[1]) throw new Error(`kernel_preds_${l} has ${k[1]} values per kernel but mask_feats ${f[1]} channels; TAMIAS reads 1 × 1 kernels only.`);
    }
  });
}

const num = (t: SoloTensor, i: number) => Number(t.data[i]);

/** Probability → logit and back as float32 does. */
const sigmoid = (v: number) => 1 / (1 + Math.exp(-v));

interface Candidate {
  /** Index over all levels' grid cells. */
  point: number;
  level: number;
  /** Cell within its level (row × S + column). */
  cell: number;
  label: number;
  score: number;
}

export function decodeSolo(outputs: Record<string, SoloTensor>, spec: SoloDecodeSpec, t: InputTransform): DecodedInstance[] {
  checkSoloOutputs(outputs, spec);
  if (spec.export === 'post-processed') return decodePostProcessed(outputs, spec, t);
  const L = spec.grids.length;
  if (spec.strides.length !== L) throw new Error('The manifest needs one stride per grid level.');
  const C = outputs.cls_preds_0!.dims[1]!;

  // Class scores per level, [C, S, S] → per cell and class; SOLOv2's are logits.
  const cands: Candidate[] = [];
  let point0 = 0;
  for (let l = 0; l < L; l++) {
    const S = spec.grids[l]!;
    const cls = outputs[`cls_preds_${l}`]!;
    const plane = S * S;
    const prob = new Float64Array(C * plane);
    for (let i = 0; i < prob.length; i++) prob[i] = spec.decoder === 'solov2' ? Math.fround(sigmoid(num(cls, i))) : num(cls, i);
    if (spec.decoder === 'solov2') pointNms(prob, C, S);
    // mmdet's order: points (row-major cells, level by level), then classes.
    for (let cell = 0; cell < plane; cell++) {
      for (let c = 0; c < C; c++) {
        const p = prob[c * plane + cell]!;
        if (p > spec.scoreThreshold) cands.push({ point: point0 + cell, level: l, cell, label: c, score: p });
      }
    }
    point0 += plane;
  }

  // Each candidate's mask at the mask resolution.
  const ref = spec.decoder === 'solov2' ? outputs.mask_feats! : outputs[spec.decoder === 'solo' ? 'mask_preds_0' : 'mask_preds_x_0']!;
  const h = ref.dims[2]!;
  const w = ref.dims[3]!;
  const hw = h * w;
  const maskOf = (c: Candidate): Float64Array => {
    const out = new Float64Array(hw);
    if (spec.decoder === 'solo') {
      const m = outputs[`mask_preds_${c.level}`]!;
      const o = c.cell * hw;
      for (let i = 0; i < hw; i++) out[i] = num(m, o + i);
    } else if (spec.decoder === 'decoupled-solo') {
      const S = spec.grids[c.level]!;
      const mx = outputs[`mask_preds_x_${c.level}`]!;
      const my = outputs[`mask_preds_y_${c.level}`]!;
      // mmdet: x from the cell's column, y from its row.
      const ox = (c.cell % S) * hw;
      const oy = Math.floor(c.cell / S) * hw;
      for (let i = 0; i < hw; i++) out[i] = Math.fround(num(mx, ox + i) * num(my, oy + i));
    } else {
      const S = spec.grids[c.level]!;
      const k = outputs[`kernel_preds_${c.level}`]!;
      const f = outputs.mask_feats!;
      const E = f.dims[1]!;
      const plane = S * S;
      for (let e = 0; e < E; e++) {
        const kv = num(k, e * plane + c.cell);
        if (kv === 0) continue;
        const o = e * hw;
        for (let i = 0; i < hw; i++) out[i] = out[i]! + kv * num(f, o + i);
      }
      for (let i = 0; i < hw; i++) out[i] = Math.fround(sigmoid(out[i]!));
    }
    return out;
  };

  // Masks, areas, the stride filter and maskness.
  interface Kept {
    c: Candidate;
    prob: Float64Array;
    bin: Uint8Array;
    area: number;
    score: number;
  }
  const kept: Kept[] = [];
  for (const c of cands) {
    const prob = maskOf(c);
    const bin = new Uint8Array(hw);
    let area = 0;
    let sum = 0;
    for (let i = 0; i < hw; i++) {
      if (prob[i]! > spec.maskThreshold) {
        bin[i] = 1;
        area++;
        sum += prob[i]!;
      }
    }
    if (!(area > spec.strides[c.level]!)) continue;
    kept.push({ c, prob, bin, area, score: Math.fround(c.score * Math.fround(sum / area)) });
  }
  if (!kept.length) return [];

  const order = spec.nms.type === 'matrix' ? matrixNms(kept, spec.nms, spec.maxInstances) : maskNms(kept, spec.nms, spec.maxInstances);
  return order.map(({ i, score }) => {
    const k = kept[i]!;
    return { label: k.c.label, score, ...toImage(k.prob, w, h, t, spec.maskThreshold) };
  });
}

/** Keep only each class's local maxima over 2 × 2 windows (F.max_pool2d(2, stride 1, padding 1)[:-1, :-1] == x), in place. */
function pointNms(prob: Float64Array, C: number, S: number): void {
  const plane = S * S;
  const keep = new Uint8Array(prob.length);
  for (let c = 0; c < C; c++) {
    const o = c * plane;
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        let m = -Infinity;
        for (let dy = -1; dy <= 0; dy++) for (let dx = -1; dx <= 0; dx++) {
          const yy = y + dy;
          const xx = x + dx;
          if (yy >= 0 && xx >= 0) m = Math.max(m, prob[o + yy * S + xx]!);
        }
        keep[o + y * S + x] = m === prob[o + y * S + x] ? 1 : 0;
      }
    }
  }
  for (let i = 0; i < prob.length; i++) if (!keep[i]) prob[i] = 0;
}

interface NmsInput {
  c: { label: number };
  bin: Uint8Array;
  area: number;
  score: number;
}

/** Sort by score, best first (ties: the lower index first). */
function sortedByScore(items: readonly { score: number }[], idx: number[]): number[] {
  return idx.sort((a, b) => items[b]!.score - items[a]!.score || a - b);
}

function intersection(a: Uint8Array, b: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < a.length; i++) n += a[i]! & b[i]!;
  return n;
}

/**
 * Matrix NMS (SOLOv2): every mask's score decays by its overlap with the
 * better masks of its class, compensated by how much those were themselves
 * overlapped; then the decayed scores below `filterThreshold` go, the rest
 * sorted, at most `max`. mmdet's mask_matrix_nms.
 */
export function matrixNms(items: readonly NmsInput[], nms: Extract<InstanceNms, { type: 'matrix' }>, max: number): { i: number; score: number }[] {
  let order = sortedByScore(items, items.map((_, i) => i));
  if (nms.preTopK > 0 && order.length > nms.preTopK) order = order.slice(0, nms.preTopK);
  const n = order.length;
  const iou = new Float64Array(n * n);
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      const A = items[order[a]!]!;
      const B = items[order[b]!]!;
      if (A.c.label !== B.c.label) continue;
      const inter = intersection(A.bin, B.bin);
      iou[a * n + b] = Math.fround(inter / (A.area + B.area - inter));
    }
  }
  // compensate[a]: the largest IoU of mask a with a better mask of its class.
  const comp = new Float64Array(n);
  for (let b = 0; b < n; b++) for (let a = 0; a < b; a++) comp[b] = Math.max(comp[b]!, iou[a * n + b]!);
  const out: { i: number; score: number }[] = [];
  for (let b = 0; b < n; b++) {
    let coef = Infinity;
    for (let a = 0; a < n; a++) {
      const d = iou[a * n + b]!;
      const v =
        nms.kernel === 'gaussian'
          ? Math.fround(Math.exp(-nms.sigma * d * d)) / Math.fround(Math.exp(-nms.sigma * comp[a]! * comp[a]!))
          : (1 - d) / (1 - comp[a]!);
      coef = Math.min(coef, Math.fround(v));
    }
    const score = Math.fround(items[order[b]!]!.score * coef);
    if (nms.filterThreshold > 0 && !(score >= nms.filterThreshold)) continue;
    out.push({ i: order[b]!, score });
  }
  out.sort((p, q) => q.score - p.score);
  return max > 0 ? out.slice(0, max) : out;
}

/** The original SOLO NMS: greedy, a mask goes when it overlaps a better mask of its class by `iou` or more. */
export function maskNms(items: readonly NmsInput[], nms: Extract<InstanceNms, { type: 'mask' }>, max: number): { i: number; score: number }[] {
  let order = sortedByScore(items, items.map((_, i) => i));
  if (nms.preTopK > 0 && order.length > nms.preTopK) order = order.slice(0, nms.preTopK);
  const kept: number[] = [];
  for (const i of order) {
    const A = items[i]!;
    const clash = kept.some((j) => {
      const B = items[j]!;
      if (B.c.label !== A.c.label) return false;
      const inter = intersection(A.bin, B.bin);
      return inter / (A.area + B.area - inter) >= nms.iou;
    });
    if (!clash) kept.push(i);
    if (max > 0 && kept.length >= max) break;
  }
  return kept.map((i) => ({ i, score: items[i]!.score }));
}

/**
 * A mask (probabilities, `w` × `h`, at 1/4 of the model input) onto the
 * image: resized to the input (bilinear, half-pixel), the padding cut off,
 * resized to the image and thresholded, as mmdet does. Only the part where
 * the mask can pass the threshold is computed.
 */
function toImage(prob: Float64Array, w: number, h: number, t: InputTransform, thr: number): Pick<DecodedInstance, 'x0' | 'y0' | 'x1' | 'y1' | 'mask'> {
  if (w * 4 !== t.inputWidth || h * 4 !== t.inputHeight) {
    throw new Error(`The masks are ${w} × ${h}; for a ${t.inputWidth} × ${t.inputHeight} input SOLO gives a quarter of it. Check the manifest's inference.inputSize.`);
  }
  const big = resize(prob, w, h, t.inputWidth, t.inputHeight);
  return inputMaskToImage(big, t.inputWidth, t.inputHeight, t, thr);
}

function inputMaskToImage(big: Float64Array, W: number, H: number, t: InputTransform, thr: number) {
  // The image inside the input (mmdet's img_shape), from the top-left (fit) or centred (letterbox).
  const cw = Math.round(t.imageWidth * t.scaleX);
  const ch = Math.round(t.imageHeight * t.scaleY);
  const ox = Math.round(t.padX);
  const oy = Math.round(t.padY);
  const crop = new Float64Array(cw * ch);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) crop[y * cw + x] = big[(y + oy) * W + (x + ox)] ?? 0;
  // A bilinear sample passes the threshold only next to a source pixel that does: compute only around those.
  let sx0 = cw;
  let sy0 = ch;
  let sx1 = -1;
  let sy1 = -1;
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      if (crop[y * cw + x]! > thr) {
        sx0 = Math.min(sx0, x);
        sx1 = Math.max(sx1, x);
        sy0 = Math.min(sy0, y);
        sy1 = Math.max(sy1, y);
      }
    }
  }
  const IW = t.imageWidth;
  const IH = t.imageHeight;
  if (sx1 < 0) return { x0: 0, y0: 0, x1: 0, y1: 0, mask: new Uint8Array(0) };
  const fx = cw / IW;
  const fy = ch / IH;
  // Image pixels whose sample point lies within one source pixel of that area.
  const X0 = Math.max(0, Math.floor((sx0 - 1 + 0.5) / fx - 0.5));
  const X1 = Math.min(IW, Math.ceil((sx1 + 1 + 0.5) / fx + 0.5));
  const Y0 = Math.max(0, Math.floor((sy0 - 1 + 0.5) / fy - 0.5));
  const Y1 = Math.min(IH, Math.ceil((sy1 + 1 + 0.5) / fy + 0.5));
  const rw = X1 - X0;
  const full = new Uint8Array(rw * (Y1 - Y0));
  let bx0 = IW;
  let by0 = IH;
  let bx1 = -1;
  let by1 = -1;
  for (let y = Y0; y < Y1; y++) {
    const sy = Math.max(0, (y + 0.5) * fy - 0.5);
    const y0 = Math.min(Math.floor(sy), ch - 1);
    const y1 = Math.min(y0 + 1, ch - 1);
    const ly = Math.fround(sy - y0);
    for (let x = X0; x < X1; x++) {
      const sx = Math.max(0, (x + 0.5) * fx - 0.5);
      const x0 = Math.min(Math.floor(sx), cw - 1);
      const x1 = Math.min(x0 + 1, cw - 1);
      const lx = Math.fround(sx - x0);
      const v =
        (1 - ly) * ((1 - lx) * crop[y0 * cw + x0]! + lx * crop[y0 * cw + x1]!) + ly * ((1 - lx) * crop[y1 * cw + x0]! + lx * crop[y1 * cw + x1]!);
      if (Math.fround(v) > thr) {
        full[(y - Y0) * rw + (x - X0)] = 1;
        bx0 = Math.min(bx0, x);
        bx1 = Math.max(bx1, x);
        by0 = Math.min(by0, y);
        by1 = Math.max(by1, y);
      }
    }
  }
  if (bx1 < 0) return { x0: 0, y0: 0, x1: 0, y1: 0, mask: new Uint8Array(0) };
  const mw = bx1 - bx0 + 1;
  const mh = by1 - by0 + 1;
  const mask = new Uint8Array(mw * mh);
  for (let y = 0; y < mh; y++) {
    const src = (y + by0 - Y0) * rw + (bx0 - X0);
    mask.set(full.subarray(src, src + mw), y * mw);
  }
  return { x0: bx0, y0: by0, x1: bx1 + 1, y1: by1 + 1, mask };
}

/** Bilinear resize, half-pixel centres, no antialias (torch interpolate, align_corners=False), float32 steps. */
function resize(src: Float64Array, sw: number, sh: number, dw: number, dh: number): Float64Array {
  const out = new Float64Array(dw * dh);
  const fx = sw / dw;
  const fy = sh / dh;
  for (let y = 0; y < dh; y++) {
    const sy = Math.max(0, (y + 0.5) * fy - 0.5);
    const y0 = Math.min(Math.floor(sy), sh - 1);
    const y1 = Math.min(y0 + 1, sh - 1);
    const ly = Math.fround(sy - y0);
    for (let x = 0; x < dw; x++) {
      const sx = Math.max(0, (x + 0.5) * fx - 0.5);
      const x0 = Math.min(Math.floor(sx), sw - 1);
      const x1 = Math.min(x0 + 1, sw - 1);
      const lx = Math.fround(sx - x0);
      out[y * dw + x] = Math.fround(
        (1 - ly) * ((1 - lx) * src[y0 * sw + x0]! + lx * src[y0 * sw + x1]!) + ly * ((1 - lx) * src[y1 * sw + x0]! + lx * src[y1 * sw + x1]!)
      );
    }
  }
  return out;
}

/** Post-processed layout: masks at the input size, the padding cut off, resized to the image, thresholded. */
function decodePostProcessed(outputs: Record<string, SoloTensor>, spec: SoloDecodeSpec, t: InputTransform): DecodedInstance[] {
  const masks = outputs.masks!;
  const [, N, H, W] = masks.dims as [number, number, number, number];
  const out: DecodedInstance[] = [];
  for (let n = 0; n < N; n++) {
    const score = num(outputs.scores!, n);
    if (!(score > spec.scoreThreshold)) continue;
    const big = new Float64Array(H * W);
    for (let i = 0; i < big.length; i++) big[i] = num(masks, n * H * W + i);
    const m = inputMaskToImage(big, W, H, t, spec.maskThreshold);
    if (m.mask.length) out.push({ label: Math.round(num(outputs.labels!, n)), score, ...m });
    if (spec.maxInstances > 0 && out.length >= spec.maxInstances) break;
  }
  return out;
}
