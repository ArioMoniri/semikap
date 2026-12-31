/**
 * Serial-section registration (issue #375): slide B (moving, e.g. the IHC
 * section) onto slide A (fixed, e.g. the H&E), on low-resolution stain
 * density images of both at the same µm/px, in two stages:
 *
 *  1. rigid: rotation, translation and an optional mirror (a section laid
 *     face down). Candidates every 15° (and mirrored) from the tissue
 *     centroids, scored by normalised cross-correlation (NCC) on a coarse
 *     level; the best refined by pattern search on each level of a pyramid;
 *  2. non-rigid: a smooth displacement field by additive demons (Thirion's
 *     force on the fixed image's gradient, Gaussian regularisation of the
 *     field), coarse to fine.
 *
 * The map goes from A to B: a point p of A's work image lands at
 * R(p + u(p)) in B's, R the rigid map and u the field. Ideas follow
 * published, permissively licensed registration work (intensity-based
 * rigid search, demons); no code is taken from it. Pure; runs in the
 * registration worker and in Node for tests.
 */

import { blur, halve, ncc, sample, type GrayImage } from './image';

export interface Rigid {
  /** Rotation, radians, about the fixed image's centre. */
  theta: number;
  /** Translation, work pixels. */
  tx: number;
  ty: number;
  /** Fixed x mirrored before the rotation. */
  mirror: boolean;
  /** Rotation centre (fixed image centre), work pixels. */
  cx: number;
  cy: number;
}

export interface Field {
  width: number;
  height: number;
  dx: Float32Array;
  dy: Float32Array;
}

export interface RegistrationResult {
  rigid: Rigid;
  field: Field | null;
  /** NCC over tissue: centroids aligned only, after rigid, after non-rigid. */
  nccStart: number;
  nccRigid: number;
  nccFinal: number;
}

export function rigidMap(r: Rigid, x: number, y: number): [number, number] {
  const px = r.mirror ? -(x - r.cx) : x - r.cx;
  const py = y - r.cy;
  const c = Math.cos(r.theta);
  const s = Math.sin(r.theta);
  return [c * px - s * py + r.cx + r.tx, s * px + c * py + r.cy + r.ty];
}

export function rigidInverse(r: Rigid, x: number, y: number): [number, number] {
  const qx = x - r.cx - r.tx;
  const qy = y - r.cy - r.ty;
  const c = Math.cos(r.theta);
  const s = Math.sin(r.theta);
  const px = c * qx + s * qy;
  const py = -s * qx + c * qy;
  return [(r.mirror ? -px : px) + r.cx, py + r.cy];
}

/** The field at a point (bilinear; 0 outside). */
export function fieldAt(f: Field, x: number, y: number): [number, number] {
  return [sample({ width: f.width, height: f.height, data: f.dx }, x, y), sample({ width: f.width, height: f.height, data: f.dy }, x, y)];
}

/** A's work pixel to B's. */
export function mapForward(r: RegistrationResult, x: number, y: number): [number, number] {
  const [ux, uy] = r.field ? fieldAt(r.field, x, y) : [0, 0];
  return rigidMap(r.rigid, x + ux, y + uy);
}

/** B's work pixel to A's (the field inverted by fixed-point iteration). */
export function mapInverse(r: RegistrationResult, x: number, y: number): [number, number] {
  const [qx, qy] = rigidInverse(r.rigid, x, y);
  if (!r.field) return [qx, qy];
  let px = qx;
  let py = qy;
  for (let i = 0; i < 20; i++) {
    const [ux, uy] = fieldAt(r.field, px, py);
    px = qx - ux;
    py = qy - uy;
  }
  return [px, py];
}

/** Moving image resampled into the fixed frame through `map`. */
function warpInto(fixedLike: { width: number; height: number }, moving: GrayImage, map: (x: number, y: number) => [number, number]): GrayImage {
  const { width: w, height: h } = fixedLike;
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [mx, my] = map(x, y);
      out[y * w + x] = sample(moving, mx, my);
    }
  return { width: w, height: h, data: out };
}

function centroid(img: GrayImage): [number, number] {
  let s = 0;
  let sx = 0;
  let sy = 0;
  for (let y = 0; y < img.height; y++)
    for (let x = 0; x < img.width; x++) {
      const v = img.data[y * img.width + x]!;
      s += v;
      sx += v * x;
      sy += v * y;
    }
  return s > 0 ? [sx / s, sy / s] : [img.width / 2, img.height / 2];
}

function scaleRigid(r: Rigid, k: number): Rigid {
  return { ...r, tx: r.tx * k, ty: r.ty * k, cx: r.cx * k, cy: r.cy * k };
}

function nccRigid(f: GrayImage, m: GrayImage, r: Rigid): number {
  return ncc(f, warpInto(f, m, (x, y) => rigidMap(r, x, y)));
}

export interface RegisterOptions {
  /** Try mirrored placements too (default true). */
  mirror?: boolean;
  /** Run the non-rigid stage (default true). */
  nonRigid?: boolean;
  /** Demons iterations per level, coarse to fine. */
  iterations?: number[];
  /** Field smoothing, pixels at each level. */
  fluid?: number;
  /** Largest move of one demons update, pixels. */
  maxStep?: number;
}

/** Register `moving` onto `fixed` (same µm/px). Both are stain density images (./image.ts). */
export function registerImages(fixed: GrayImage, moving: GrayImage, opts: RegisterOptions = {}): RegistrationResult {
  // Pyramids, smoothed so the optimisers see shapes rather than nuclei.
  const levels = Math.max(1, Math.min(4, Math.floor(Math.log2(Math.min(fixed.width, fixed.height) / 32)) + 1));
  const fp: GrayImage[] = [blur(fixed, 1)];
  const mp: GrayImage[] = [blur(moving, 1)];
  for (let i = 1; i < levels; i++) {
    fp.unshift(blur(halve(fp[0]!), 1));
    mp.unshift(blur(halve(mp[0]!), 1));
  }
  // 1. Rigid: candidates on the coarsest level.
  const f0 = fp[0]!;
  const m0 = mp[0]!;
  const [fcx, fcy] = centroid(f0);
  const [mcx, mcy] = centroid(m0);
  const base: Rigid = { theta: 0, tx: 0, ty: 0, mirror: false, cx: f0.width / 2, cy: f0.height / 2 };
  let best = { r: base, score: -Infinity };
  let start = -Infinity;
  for (const mirror of opts.mirror === false ? [false] : [false, true]) {
    for (let deg = 0; deg < 360; deg += 15) {
      const theta = (deg * Math.PI) / 180;
      // Translation that puts A's tissue centroid on B's.
      const r0: Rigid = { ...base, theta, mirror };
      const [qx, qy] = rigidMap(r0, fcx, fcy);
      const r = { ...r0, tx: mcx - qx, ty: mcy - qy };
      const score = nccRigid(f0, m0, r);
      if (deg === 0 && !mirror) start = score;
      if (score > best.score) best = { r, score };
    }
  }
  // Refine by pattern search, level by level.
  let rigid = best.r;
  for (let l = 0; l < levels; l++) {
    if (l > 0) rigid = scaleRigid(rigid, fp[l]!.width / fp[l - 1]!.width);
    const f = fp[l]!;
    const m = mp[l]!;
    let score = nccRigid(f, m, rigid);
    let dt = l === 0 ? (8 * Math.PI) / 180 : (2 * Math.PI) / 180;
    let dp = l === 0 ? 4 : 2;
    while (dt > 0.0005 || dp > 0.05) {
      let moved = false;
      for (const [k, d] of [
        ['theta', dt],
        ['tx', dp],
        ['ty', dp],
      ] as const) {
        for (const sgn of [1, -1]) {
          const cand = { ...rigid, [k]: rigid[k] + sgn * d };
          const s = nccRigid(f, m, cand);
          if (s > score + 1e-7) {
            rigid = cand;
            score = s;
            moved = true;
            break;
          }
        }
      }
      if (!moved) {
        dt /= 2;
        dp /= 2;
      }
    }
  }
  const fineF = fp[levels - 1]!;
  const fineM = mp[levels - 1]!;
  const nccR = nccRigid(fineF, fineM, rigid);
  if (opts.nonRigid === false) {
    return { rigid, field: null, nccStart: start, nccRigid: nccR, nccFinal: nccR };
  }

  // 2. Demons on the rigidly aligned moving image, coarse to fine.
  const iters = opts.iterations ?? [80, 60, 40, 20];
  const fluid = opts.fluid ?? 2;
  const maxStep = opts.maxStep ?? 1;
  let field: Field | null = null;
  for (let l = 0; l < levels; l++) {
    const f = fp[l]!;
    const scale = f.width / fineF.width;
    const rl = scaleRigid(rigid, scale);
    const mr = warpInto(f, mp[l]!, (x, y) => rigidMap(rl, x, y));
    const w = f.width;
    const h = f.height;
    let dx: Float32Array = new Float32Array(w * h);
    let dy: Float32Array = new Float32Array(w * h);
    if (field) {
      const k = w / field.width;
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const [ux, uy] = fieldAt(field, x / k, y / k);
          dx[y * w + x] = ux * k;
          dy[y * w + x] = uy * k;
        }
    }
    // Fixed image gradient (central differences).
    const gx = new Float32Array(w * h);
    const gy = new Float32Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        gx[y * w + x] = (f.data[y * w + Math.min(w - 1, x + 1)]! - f.data[y * w + Math.max(0, x - 1)]!) / 2;
        gy[y * w + x] = (f.data[Math.min(h - 1, y + 1) * w + x]! - f.data[Math.max(0, y - 1) * w + x]!) / 2;
      }
    const n = iters[Math.min(iters.length - 1, iters.length - levels + l)] ?? 20;
    for (let it = 0; it < n; it++) {
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          const diff = sample(mr, x + dx[i]!, y + dy[i]!) - f.data[i]!;
          const g2 = gx[i]! * gx[i]! + gy[i]! * gy[i]!;
          const den = g2 + diff * diff;
          if (den < 1e-9) continue;
          let ux = (-diff * gx[i]!) / den;
          let uy = (-diff * gy[i]!) / den;
          const len = Math.hypot(ux, uy);
          if (len > maxStep) {
            ux *= maxStep / len;
            uy *= maxStep / len;
          }
          dx[i] = dx[i]! + ux;
          dy[i] = dy[i]! + uy;
        }
      dx = blur({ width: w, height: h, data: dx }, fluid).data;
      dy = blur({ width: w, height: h, data: dy }, fluid).data;
    }
    field = { width: w, height: h, dx, dy };
  }
  const result: RegistrationResult = { rigid, field, nccStart: start, nccRigid: nccR, nccFinal: 0 };
  result.nccFinal = ncc(fineF, warpInto(fineF, fineM, (x, y) => mapForward(result, x, y)));
  // A field that makes the match worse is dropped.
  if (result.nccFinal < nccR) return { ...result, field: null, nccFinal: nccR };
  return result;
}
