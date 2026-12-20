/**
 * Pure reconstruction/rasterization cores for DICOM reference import (no dcmjs,
 * no DOM) so they can be unit-tested in isolation. The dcmjs-dependent parsers
 * (`dicom-seg-import.ts`, `rtstruct-import.ts`) call into these.
 */

import { rasterizePolygon, type Poly } from './rasterize';
import { cross, dot, normalize, type Vec3, type VolumeGeometry } from '../ohif/geometry';
import { maxOf, minOf } from '../stats/extent';

export interface ImportedMask {
  mask: Uint8Array;
  dims: [number, number, number];
}

// --- DICOM-SEG volume reconstruction ---

/**
 * How the pixels of a DICOM-SEG are read (PS3.3 C.8.20.2):
 *  - BINARY: 1 bit per pixel packed across all frames, LSB first (or, from
 *    some writers, 8 bits per pixel); any value above 0 is in the segment.
 *  - FRACTIONAL: 8 bits; a pixel is in the segment at or above half of the
 *    Maximum Fractional Value (255 when the file leaves it out).
 *  - LABELMAP: 8 or 16 bits; the value is the segment number, 0 is none.
 */
export type SegmentationKind = 'BINARY' | 'FRACTIONAL' | 'LABELMAP';

export interface SegFrame {
  /** Segment number → becomes the voxel label (ignored for LABELMAP, whose values are the numbers). */
  segment: number;
  /** 0-based z-slice index this frame maps to. */
  z: number;
}

export interface SegSource {
  rows: number;
  columns: number;
  depth: number;
  /** Bits Allocated: 1 (packed BINARY), 8 or 16. */
  bitsAllocated: number;
  /** Segmentation Type; without it 1 bit reads as BINARY and 8 bits as FRACTIONAL (the older reading). */
  kind?: SegmentationKind;
  /** Maximum Fractional Value of a FRACTIONAL SEG (default 255). */
  maxFractional?: number;
  pixelData: Uint8Array;
  frames: SegFrame[];
}

/** Voxels where two segments both claim a voxel: `kept` (the higher number) holds them. */
export interface SegOverlap {
  lost: number;
  kept: number;
  voxels: number;
}

/**
 * Reconstruct a label volume from segmentation frames. Where segments
 * overlap, the higher segment number is kept, whatever the frame order; the
 * overlaps are counted so the reader can say so. The caller checks that
 * `pixelData` holds every frame.
 */
export function reconstructSegVolume(src: SegSource): ImportedMask & { overlaps: SegOverlap[] } {
  const { rows, columns, depth } = src;
  const framePixels = rows * columns;
  const mask = new Uint8Array(columns * rows * depth);
  const kind: SegmentationKind = src.kind ?? (src.bitsAllocated === 1 ? 'BINARY' : 'FRACTIONAL');
  const max = src.maxFractional && src.maxFractional > 0 ? src.maxFractional : 255;
  const wide = src.bitsAllocated === 16;
  const words = wide ? new DataView(src.pixelData.buffer, src.pixelData.byteOffset, src.pixelData.byteLength) : null;
  const value = (index: number): number => {
    if (src.bitsAllocated === 1) {
      const byte = src.pixelData[index >> 3] ?? 0;
      return (byte >> (index & 7)) & 1;
    }
    if (words) return 2 * index + 1 < words.byteLength ? words.getUint16(2 * index, true) : 0;
    return src.pixelData[index] ?? 0;
  };
  const overlaps = new Map<string, SegOverlap>();
  for (let f = 0; f < src.frames.length; f++) {
    const { segment, z } = src.frames[f]!;
    if (z < 0 || z >= depth) continue;
    const base = z * framePixels;
    for (let p = 0; p < framePixels; p++) {
      const v = value(f * framePixels + p);
      let label = 0;
      if (kind === 'LABELMAP') label = v;
      else if (kind === 'FRACTIONAL' ? 2 * v >= max && v > 0 : v > 0) label = segment;
      if (!label) continue;
      if (label > 255) throw new Error(`This DICOM-SEG uses segment number ${label}; up to 255 can be scored.`);
      const was = mask[base + p]!;
      if (was === label) continue;
      if (was) {
        const lost = Math.min(was, label);
        const kept = Math.max(was, label);
        const key = `${lost}:${kept}`;
        const o = overlaps.get(key) ?? { lost, kept, voxels: 0 };
        o.voxels++;
        overlaps.set(key, o);
      }
      if (label > was) mask[base + p] = label;
    }
  }
  return { mask, dims: [columns, rows, depth], overlaps: [...overlaps.values()].sort((x, y) => x.lost - y.lost || x.kept - y.kept) };
}

/** Where one SEG frame lies, as the file says (per-frame group, else shared group). */
export interface FramePlane {
  /** Image Position (Patient) of the frame's first pixel, LPS mm. */
  position?: Vec3;
  /** Image Orientation (Patient): row direction, then column direction. */
  orientation?: number[];
  /** Pixel Spacing: [between rows, between columns]. */
  pixelSpacing?: number[];
  /** Spacing Between Slices, when the file gives it. */
  spacingBetweenSlices?: number;
  /** Segment number (0 for a LABELMAP frame), to find two frames of one segment at one position. */
  segment: number;
}

export interface SegStack {
  /** The SEG's own grid, LPS. */
  geometry: VolumeGeometry;
  /** Slice of the grid each frame lies on. */
  z: number[];
  /** What had to be worked out, for the load message. */
  note?: string;
}

/** Most voxels a SEG (its frames, or its grid) may have: 2^28. */
export const MAX_SEG_VOXELS = 268_435_456;
export const TOO_LARGE =
  'This DICOM-SEG is too large to read here (more than 268 million voxels); save the segmentation on the grid of the series it was drawn on, or as NIfTI on that grid.';
/** The end of every sentence that refuses a SEG whose geometry cannot be worked out, with what to do instead. */
const NOT_PLACED = 'so it cannot be placed on the image. Export the segmentation again from the program that made it, or save it as NIfTI.';

const close = (a: number, b: number, rel = 1e-3) => Math.abs(a - b) <= rel * Math.max(Math.abs(a), Math.abs(b), 1e-9);
const mm = (x: number, digits = 3) => `${Number(x.toFixed(digits))} mm`;
/** How far a header's Spacing Between Slices may be off the frames' own even step (rounding when it was written). */
const SBS_ROUNDING = 0.005;

/**
 * The SEG's own grid from the position and orientation of every frame,
 * never from the frame order. Frames may come in any order and empty slices
 * may be left out. The slice step is, in this order:
 *  1. Spacing Between Slices, when the file gives it and fits the frames; when
 *     it is off by rounding (under 0.5 %) and the frames lie on one even step,
 *     that step, with a note; otherwise refused;
 *  2. when the frames lie on the slices of the open series with its pixel
 *     grid (a SEG made on that series): the series' step, so slices with no
 *     frame are empty; unless Slice Thickness equals the gap between frames,
 *     which marks a coarser stack;
 *  3. otherwise the frame positions: span / round(span / smallest gap).
 * Slice Thickness is not a spacing (slices may overlap or leave gaps), so it
 * is only used as the sign in 2. Throws a plain sentence when the frames
 * cannot be placed on one evenly spaced stack.
 */
export function segStackGeometry(
  frames: FramePlane[],
  opts: { rows: number; columns: number; sliceThickness?: number; target?: VolumeGeometry }
): SegStack {
  const { rows, columns, target } = opts;
  if (frames.length === 0) throw new Error('This DICOM-SEG has no frames.');
  if (frames.some((f) => !f.position)) throw new Error(`This DICOM-SEG gives no slice positions, ${NOT_PLACED}`);
  const orient = frames[0]!.orientation;
  if (!orient || orient.length < 6 || orient.some((v) => !Number.isFinite(v))) {
    throw new Error(`This DICOM-SEG gives no image orientation, ${NOT_PLACED}`);
  }
  for (const f of frames) {
    const o = f.orientation;
    if (!o || o.length < 6 || o.some((v, i) => Math.abs(v - orient[i]!) > 1e-3)) {
      throw new Error(`The frames of this DICOM-SEG are not all in one plane orientation, ${NOT_PLACED}`);
    }
  }
  const ps = frames[0]!.pixelSpacing;
  if (!ps || ps.length < 2 || !(ps[0]! > 0) || !(ps[1]! > 0)) throw new Error(`This DICOM-SEG gives no pixel spacing, ${NOT_PLACED}`);
  for (const f of frames) {
    const q = f.pixelSpacing;
    if (!q || q.length < 2 || !close(q[0]!, ps[0]!, 1e-4) || !close(q[1]!, ps[1]!, 1e-4)) {
      throw new Error(`The frames of this DICOM-SEG have different pixel spacings, ${NOT_PLACED}`);
    }
  }
  const sbsValues = frames.map((f) => f.spacingBetweenSlices).filter((v): v is number => v !== undefined && Number.isFinite(v) && v !== 0);
  if (sbsValues.some((v) => !close(Math.abs(v), Math.abs(sbsValues[0]!), 1e-4))) {
    throw new Error(`The frames of this DICOM-SEG give different Spacing Between Slices, ${NOT_PLACED}`);
  }
  const sbs = sbsValues.length ? Math.abs(sbsValues[0]!) : undefined;

  const r = normalize(orient.slice(0, 3));
  const c = normalize(orient.slice(3, 6));
  const n = normalize(cross(r, c));
  if (Math.abs(dot(r, c)) > 1e-3 || dot(n, n) < 0.5) {
    throw new Error(`The image orientation in this DICOM-SEG is not valid, ${NOT_PLACED}`);
  }
  const d = frames.map((f) => dot(f.position!, n));
  const d0 = minOf(d);
  const first = frames[d.indexOf(d0)]!.position!;
  // Every frame must lie on the stack through the first one (no in-plane shift).
  const inPlaneTol = 0.01 * Math.min(ps[0]!, ps[1]!) + 1e-3;
  for (const f of frames) {
    const off = [0, 1, 2].map((a) => f.position![a]! - first[a]!);
    if (Math.abs(dot(off, r)) > inPlaneTol || Math.abs(dot(off, c)) > inPlaneTol) {
      throw new Error('The frames of this DICOM-SEG are shifted against each other, so they do not form one stack of slices.');
    }
  }
  const x = d.map((v) => v - d0);
  const span = maxOf(x);
  // Distinct positions, frames within 1 µm of each other taken as one.
  const sorted = [...x].sort((a, b) => a - b);
  const distinct: number[] = [];
  for (const v of sorted) if (distinct.length === 0 || v - distinct[distinct.length - 1]! > 1e-3) distinct.push(v);
  const fits = (step: number) => step > 1e-3 && distinct.every((v) => Math.abs(v / step - Math.round(v / step)) * step <= Math.max(0.01, 0.02 * step));

  let minGap = Infinity;
  for (let i = 1; i < distinct.length; i++) minGap = Math.min(minGap, distinct[i]! - distinct[i - 1]!);
  const gapStep = distinct.length > 1 ? span / Math.round(span / minGap) : NaN;
  const tStep = target ? Math.abs(target.spacing[2]) : NaN;

  let step: number;
  let note: string | undefined;
  if (sbs !== undefined) {
    if (fits(sbs)) step = sbs;
    else {
      // A header value rounded when written (0.703125 printed as 0.703) is off by a little on every slice, which adds up
      // over a long stack. When the frames lie on an even step within SBS_ROUNDING of it, that step is the true one.
      const count = Math.round(span / sbs);
      const own = count > 0 ? span / count : NaN;
      if (!(Math.abs(own - sbs) <= SBS_ROUNDING * sbs) || !fits(own)) {
        throw new Error(`The frame positions in this DICOM-SEG do not match its Spacing Between Slices, ${NOT_PLACED}`);
      }
      step = own;
      note = `The file gives its Spacing Between Slices as ${mm(sbs, 5)}, but its frames lie ${mm(own, 5)} apart; ${mm(own, 5)} was used.`;
    }
  } else if (distinct.length === 1) {
    step = target && parallel(target, n) ? tStep : opts.sliceThickness && opts.sliceThickness > 0 ? opts.sliceThickness : 1;
  } else {
    const thick = opts.sliceThickness;
    const coarser = thick !== undefined && thick > 0 && close(thick, gapStep, 0.01) && !close(gapStep, tStep, 0.01);
    if (target && !coarser && onOpenGrid(target, { r, c, n, ps, first, x: distinct })) {
      step = tStep;
      if (Math.round(span / step) + 1 > distinct.length) {
        note = 'The file does not give its slice spacing; its frames lie on slices of the open series, so the slices between them were read as empty.';
      }
    } else {
      if (!fits(gapStep)) throw new Error(`The slices of this DICOM-SEG are not evenly spaced, ${NOT_PLACED}`);
      step = gapStep;
      note = `The file does not give its slice spacing; it was taken as ${mm(step)} from the positions of its frames.`;
    }
  }
  const depth = Math.round(span / step) + 1;
  if (depth * rows * columns > MAX_SEG_VOXELS) throw new Error(TOO_LARGE);
  const z = x.map((v) => Math.round(v / step));
  const seen = new Set<string>();
  frames.forEach((f, i) => {
    const key = `${f.segment}:${z[i]}`;
    if (seen.has(key)) {
      throw new Error(
        f.segment
          ? `Two frames of segment ${f.segment} in this DICOM-SEG lie at the same position, ${NOT_PLACED}`
          : `Two frames of this DICOM-SEG lie at the same position, ${NOT_PLACED}`
      );
    }
    seen.add(key);
  });
  return {
    geometry: { dims: [columns, rows, depth], spacing: [ps[1]!, ps[0]!, step], origin: [...first] as Vec3, direction: [...r, ...c, ...n] },
    z,
    ...(note ? { note } : {}),
  };
}

function parallel(target: VolumeGeometry, n: Vec3): boolean {
  return Math.abs(Math.abs(dot(normalize(target.direction.slice(6, 9)), n)) - 1) < 1e-3;
}

/** The frames' pixels and slices lie on the open series' voxel grid (a SEG made on that series). */
function onOpenGrid(target: VolumeGeometry, s: { r: Vec3; c: Vec3; n: Vec3; ps: number[]; first: Vec3; x: number[] }): boolean {
  const tr = normalize(target.direction.slice(0, 3));
  const tc = normalize(target.direction.slice(3, 6));
  const tk = normalize(target.direction.slice(6, 9));
  if (Math.abs(dot(tr, s.r) - 1) > 1e-3 || Math.abs(dot(tc, s.c) - 1) > 1e-3 || !parallel(target, s.n)) return false;
  if (!close(s.ps[1]!, target.spacing[0], 1e-3) || !close(s.ps[0]!, target.spacing[1], 1e-3)) return false;
  const off = [0, 1, 2].map((a) => s.first[a]! - target.origin[a]!);
  const integral = (v: number) => Math.abs(v - Math.round(v)) < 0.01;
  const step = Math.abs(target.spacing[2]);
  const k0 = dot(off, tk) / target.spacing[2];
  const sign = Math.sign(dot(tk, s.n)) * Math.sign(target.spacing[2]);
  return (
    integral(dot(off, tr) / target.spacing[0]) &&
    integral(dot(off, tc) / target.spacing[1]) &&
    s.x.every((v) => integral(k0 + (sign * v) / step))
  );
}

/** Segmented voxels of a SEG that the open series cannot hold. */
export interface OutsideTarget {
  /** Segmented voxels left out: never read by the resampling, and beyond the open series. */
  voxels: number;
  /** Slices of the SEG with segmented voxels, all of them left out. */
  slices: number;
}

/**
 * How much of a label mask on the SEG's own grid is left out of the open
 * series. The resampling reads, for each voxel of the series, its nearest
 * SEG voxel (`sampled` marks those it read); a segmented voxel is left out
 * when it was never read and its centre lies beyond the series, at least
 * half a voxel past its first or last voxel on any axis (or exactly half a
 * voxel, a tie the resampling did not take). A finer SEG has
 * voxels between the series' sampling points that are never read; those lie
 * inside the series and are not counted, as any downsampling drops them.
 */
export function outsideTarget(mask: ArrayLike<number>, sampled: ArrayLike<number>, own: VolumeGeometry, target: VolumeGeometry): OutsideTarget {
  const [sx, sy, sz] = own.dims;
  const [tx, ty, tz] = target.dims;
  const axis = (g: VolumeGeometry, a: number): Vec3 => [0, 1, 2].map((d) => g.direction[3 * a + d]! * g.spacing[a]!) as Vec3;
  const [a, b, c] = [0, 1, 2].map((i) => axis(target, i)) as [Vec3, Vec3, Vec3];
  // Inverse of the matrix whose columns are the target's voxel steps.
  const det = dot(a, cross(b, c));
  if (!(Math.abs(det) > 1e-12)) throw new Error('The series open in the viewer has no valid voxel grid.');
  const inv = [cross(b, c), cross(c, a), cross(a, b)].map((row) => row.map((v) => v / det) as Vec3);
  const toTarget = (p: Vec3): Vec3 => {
    const d: Vec3 = [p[0] - target.origin[0], p[1] - target.origin[1], p[2] - target.origin[2]];
    return [dot(inv[0]!, d), dot(inv[1]!, d), dot(inv[2]!, d)];
  };
  const [si, sj, sk] = [0, 1, 2].map((i) => axis(own, i)) as [Vec3, Vec3, Vec3];
  const o = toTarget(own.origin);
  const step = (s: Vec3): Vec3 => {
    const q = toTarget([own.origin[0] + s[0], own.origin[1] + s[1], own.origin[2] + s[2]]);
    return [q[0] - o[0], q[1] - o[1], q[2] - o[2]];
  };
  const [di, dj, dk] = [step(si), step(sj), step(sk)];
  const beyond = (v: number, n: number) => v <= -0.5 || v >= n - 0.5;
  let voxels = 0;
  let slices = 0;
  for (let k = 0; k < sz; k++) {
    let inSlice = 0;
    let outSlice = 0;
    for (let j = 0; j < sy; j++) {
      const base = sx * (j + sy * k);
      for (let i = 0; i < sx; i++) {
        if (!mask[base + i]) continue;
        inSlice++;
        if (sampled[base + i]) continue;
        const x = o[0] + i * di[0] + j * dj[0] + k * dk[0];
        const y = o[1] + i * di[1] + j * dj[1] + k * dk[1];
        const z = o[2] + i * di[2] + j * dj[2] + k * dk[2];
        if (beyond(x, tx) || beyond(y, ty) || beyond(z, tz)) outSlice++;
      }
    }
    voxels += outSlice;
    if (inSlice > 0 && outSlice === inSlice) slices++;
  }
  return { voxels, slices };
}

// --- RTSTRUCT contour rasterization ---

export interface Grid {
  origin: [number, number, number];
  spacing: [number, number, number];
  dims: [number, number, number];
}

/** Map a patient-space point (mm) to fractional voxel indices (axial, axis-aligned). */
export function patientToVoxel(p: [number, number, number], grid: Grid): { x: number; y: number; z: number } {
  return {
    x: (p[0] - grid.origin[0]) / grid.spacing[0],
    y: (p[1] - grid.origin[1]) / grid.spacing[1],
    z: Math.round((p[2] - grid.origin[2]) / grid.spacing[2]),
  };
}

export interface VoxelContour {
  z: number;
  label: number;
  points: [number, number][];
}

/** Rasterize per-slice voxel contours into a label volume. */
export function rasterizeContours(contours: VoxelContour[], dims: [number, number, number]): Uint8Array {
  const [nx, ny, nz] = dims;
  const mask = new Uint8Array(nx * ny * nz);
  const framePixels = nx * ny;
  for (const c of contours) {
    if (c.z < 0 || c.z >= nz || c.points.length < 3) continue;
    const poly: Poly = { points: c.points };
    const slice = rasterizePolygon(poly, nx, ny, 1);
    const base = c.z * framePixels;
    for (let p = 0; p < framePixels; p++) {
      if (slice[p]) mask[base + p] = c.label;
    }
  }
  return mask;
}
