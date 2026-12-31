/**
 * Serial-section registration between two slides (issue #375): both are
 * read as thumbnails at one common µm/px (the "work" resolution), registered
 * there (./register.ts), and points, regions and model results are carried
 * between their level-0 pixels.
 */

import type { MppPair, PathologyROI, PathologyRunOutput } from '../../../types';
import { mapForward, mapInverse, type RegistrationResult } from './register';

export interface SlideSize {
  width: number;
  height: number;
  mpp: MppPair;
}

/** µm per work pixel: the larger slide's longer side in µm over `maxSide`. */
export function workMpp(a: SlideSize, b: SlideSize, maxSide = 512): number {
  const um = Math.max(a.width * a.mpp.x, a.height * a.mpp.y, b.width * b.mpp.x, b.height * b.mpp.y);
  return um / maxSide;
}

/** Work-image size of a slide. */
export function workSize(s: SlideSize, mpp: number): { width: number; height: number } {
  return { width: Math.max(8, Math.round((s.width * s.mpp.x) / mpp)), height: Math.max(8, Math.round((s.height * s.mpp.y) / mpp)) };
}

/** Preview colours: a result carried across, and a region carried across. */
export const CARRIED_RESULT_FILL = 'rgba(34, 197, 94, 0.45)';
export const CARRIED_REGION_STROKE = 'rgb(234, 88, 12)';

export type RegistrationQuality = 'good' | 'check' | 'poor';

export interface SlideRegistration {
  workMpp: number;
  a: SlideSize;
  b: SlideSize;
  result: RegistrationResult;
  quality: RegistrationQuality;
  /** Rotation in degrees, translation in µm, for the summary. */
  rotationDeg: number;
  shiftUm: [number, number];
  mirror: boolean;
}

/** NCC of the stain density after registration: 0.7 or more good, 0.5 to 0.7 check by eye, below poor. */
export function quality(ncc: number): RegistrationQuality {
  return ncc >= 0.7 ? 'good' : ncc >= 0.5 ? 'check' : 'poor';
}

export function describeRegistration(a: SlideSize, b: SlideSize, mpp: number, result: RegistrationResult): SlideRegistration {
  let deg = (result.rigid.theta * 180) / Math.PI;
  deg = ((((deg + 180) % 360) + 360) % 360) - 180;
  return {
    workMpp: mpp,
    a,
    b,
    result,
    quality: quality(result.nccFinal),
    rotationDeg: deg,
    shiftUm: [result.rigid.tx * mpp, result.rigid.ty * mpp],
    mirror: result.rigid.mirror,
  };
}

/** A level-0 point of slide A to slide B's level 0. */
export function aToB(r: SlideRegistration, x: number, y: number): [number, number] {
  const [wx, wy] = mapForward(r.result, (x * r.a.mpp.x) / r.workMpp, (y * r.a.mpp.y) / r.workMpp);
  return [(wx * r.workMpp) / r.b.mpp.x, (wy * r.workMpp) / r.b.mpp.y];
}

/** A level-0 point of slide B to slide A's level 0. */
export function bToA(r: SlideRegistration, x: number, y: number): [number, number] {
  const [wx, wy] = mapInverse(r.result, (x * r.b.mpp.x) / r.workMpp, (y * r.b.mpp.y) / r.workMpp);
  return [(wx * r.workMpp) / r.a.mpp.x, (wy * r.workMpp) / r.a.mpp.y];
}

/** A polygon (level-0 points) of slide A on slide B, each vertex mapped; edges subdivided so they follow the field. */
function polygonAToB(r: SlideRegistration, points: readonly [number, number][], step = 8): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const q = points[(i + 1) % points.length]!;
    for (let k = 0; k < step; k++) {
      const t = k / step;
      out.push(aToB(r, p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t));
    }
  }
  return out;
}

/** A rectangle of slide A as the polygon it becomes on slide B. */
export function rectAToB(r: SlideRegistration, rect: PathologyROI): [number, number][] {
  const { x, y, width: w, height: h } = rect;
  return polygonAToB(r, [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ]);
}

/**
 * A model result of slide A as a result on slide B: B's grid at the result's
 * µm/px (coarser past `maxSide` pixels) over the box the result's region becomes on B, each pixel read from
 * A's result at the point it maps back to. Patches (classification, detection)
 * move with their centres; their size is kept.
 */
export function transferRun(r: SlideRegistration, run: PathologyRunOutput, maxSide = 1024): PathologyRunOutput {
  const poly = rectAToB(r, run.roi);
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [px, py] of poly) {
    minX = Math.min(minX, px);
    minY = Math.min(minY, py);
    maxX = Math.max(maxX, px);
    maxY = Math.max(maxY, py);
  }
  const x0 = Math.max(0, Math.floor(minX));
  const y0 = Math.max(0, Math.floor(minY));
  const x1 = Math.min(r.b.width, Math.ceil(maxX));
  const y1 = Math.min(r.b.height, Math.ceil(maxY));
  if (x1 <= x0 || y1 <= y0) throw new Error('The result lies outside the other section after registration.');
  // Level-0 pixels of B per result pixel, from the result's µm/px; coarser when the grid would pass `maxSide`.
  const coarse = Math.max(1, Math.max((x1 - x0) / (run.mpp / r.b.mpp.x), (y1 - y0) / (run.mpp / r.b.mpp.y)) / maxSide);
  const sx = (run.mpp * coarse) / r.b.mpp.x;
  const sy = (run.mpp * coarse) / r.b.mpp.y;
  const W = Math.max(1, Math.round((x1 - x0) / sx));
  const H = Math.max(1, Math.round((y1 - y0) / sy));
  const empty = run.transparentLabel ?? 0;
  const buffer = new Uint8Array(W * H).fill(empty);
  for (let j = 0; j < H; j++)
    for (let i = 0; i < W; i++) {
      const [ax, ay] = bToA(r, x0 + (i + 0.5) * sx, y0 + (j + 0.5) * sy);
      const u = Math.floor(((ax - run.roi.x) / run.roi.width) * run.resultWidth);
      const v = Math.floor(((ay - run.roi.y) / run.roi.height) * run.resultHeight);
      if (u >= 0 && v >= 0 && u < run.resultWidth && v < run.resultHeight) buffer[j * W + i] = run.buffer[v * run.resultWidth + u]!;
    }
  const patches = run.patches?.map((p) => {
    const [cx, cy] = aToB(r, p.x + p.width / 2, p.y + p.height / 2);
    const w = (p.width * r.a.mpp.x) / r.b.mpp.x;
    const h = (p.height * r.a.mpp.y) / r.b.mpp.y;
    return { ...p, x: cx - w / 2, y: cy - h / 2, width: w, height: h };
  });
  const { instances: _drop, ...rest } = run;
  return {
    ...rest,
    mpp: run.mpp * coarse,
    roi: { x: x0, y: y0, width: W * sx, height: H * sy },
    slideMpp: { ...r.b.mpp },
    resultWidth: W,
    resultHeight: H,
    buffer,
    ...(patches ? { patches } : {}),
  };
}
