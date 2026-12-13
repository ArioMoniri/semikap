/**
 * Pure reconstruction/rasterization cores for DICOM reference import (no dcmjs,
 * no DOM) so they can be unit-tested in isolation. The dcmjs-dependent parsers
 * (`dicom-seg-import.ts`, `rtstruct-import.ts`) call into these.
 */

import { rasterizePolygon, type Poly } from './rasterize';
import { cross, dot, normalize, type Vec3, type VolumeGeometry } from '../ohif/geometry';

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

/**
 * Reconstruct a label volume from segmentation frames. Where segments
 * overlap, the higher segment number is kept, whatever the frame order.
 */
export function reconstructSegVolume(src: SegSource): ImportedMask {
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
  for (let f = 0; f < src.frames.length; f++) {
    const { segment, z } = src.frames[f]!;
    if (z < 0 || z >= depth) continue;
    const base = z * framePixels;
    for (let p = 0; p < framePixels; p++) {
      const v = value(f * framePixels + p);
      let label = 0;
      if (kind === 'LABELMAP') label = v;
      else if (kind === 'FRACTIONAL' ? 2 * v >= max && v > 0 : v > 0) label = segment;
      if (label > 255) throw new Error(`This DICOM-SEG uses segment number ${label}; up to 255 can be scored.`);
      if (label > mask[base + p]!) mask[base + p] = label;
    }
  }
  return { mask, dims: [columns, rows, depth] };
}

/** Where one SEG frame lies, as the file says (per-frame group, else shared group). */
export interface FramePlane {
  /** Image Position (Patient) of the frame's first pixel, LPS mm. */
  position?: Vec3;
  /** Image Orientation (Patient): row direction, then column direction. */
  orientation?: number[];
}

export interface SegStack {
  /** The SEG's own grid, LPS. */
  geometry: VolumeGeometry;
  /** Slice of the grid each frame lies on. */
  z: number[];
}

const MAX_SLICES = 4096;

/**
 * The SEG's own grid from the position and orientation of every frame,
 * never from the frame order. Frames may come in any order and empty slices
 * may be left out. The slice step is, in this order: the open series' step
 * when the frames lie on it (`stepHints`), Spacing Between Slices, else the
 * smallest gap between frames. Throws a plain sentence when the frames
 * cannot be placed on one evenly spaced stack.
 */
export function segStackGeometry(
  frames: FramePlane[],
  opts: { rows: number; columns: number; pixelSpacing?: number[]; stepHints?: number[] }
): SegStack {
  const { rows, columns } = opts;
  if (frames.length === 0) throw new Error('This DICOM-SEG has no frames.');
  if (frames.some((f) => !f.position)) {
    throw new Error('This DICOM-SEG gives no slice positions for its frames, so it cannot be placed on the image.');
  }
  const orient = frames[0]!.orientation;
  if (!orient || orient.length < 6 || orient.some((v) => !Number.isFinite(v))) {
    throw new Error('This DICOM-SEG gives no image orientation, so it cannot be placed on the image.');
  }
  for (const f of frames) {
    const o = f.orientation;
    if (!o || o.length < 6 || o.some((v, i) => Math.abs(v - orient[i]!) > 1e-3)) {
      throw new Error('The frames of this DICOM-SEG are not all in one plane orientation, so it cannot be placed on the image.');
    }
  }
  const ps = opts.pixelSpacing;
  if (!ps || ps.length < 2 || !(ps[0]! > 0) || !(ps[1]! > 0)) {
    throw new Error('This DICOM-SEG gives no pixel spacing, so it cannot be placed on the image.');
  }
  const r = normalize(orient.slice(0, 3));
  const c = normalize(orient.slice(3, 6));
  const n = normalize(cross(r, c));
  if (Math.abs(dot(r, c)) > 1e-3 || dot(n, n) < 0.5) {
    throw new Error('The image orientation in this DICOM-SEG is not valid, so it cannot be placed on the image.');
  }
  const d = frames.map((f) => dot(f.position!, n));
  const first = frames[d.indexOf(Math.min(...d))]!.position!;
  // Every frame must lie on the stack through the first one (no in-plane shift).
  const inPlaneTol = 0.01 * Math.min(ps[0]!, ps[1]!) + 1e-3;
  for (const f of frames) {
    const off = [0, 1, 2].map((a) => f.position![a]! - first[a]!);
    if (Math.abs(dot(off, r)) > inPlaneTol || Math.abs(dot(off, c)) > inPlaneTol) {
      throw new Error('The frames of this DICOM-SEG are shifted against each other, so they do not form one stack of slices.');
    }
  }
  const d0 = Math.min(...d);
  const span = Math.max(...d) - d0;
  const distinct = [...new Set(d.map((x) => Math.round((x - d0) * 1000) / 1000))].sort((a, b) => a - b);
  let minGap = Infinity;
  for (let i = 1; i < distinct.length; i++) minGap = Math.min(minGap, distinct[i]! - distinct[i - 1]!);
  const fits = (step: number) =>
    step > 1e-3 && distinct.every((x) => Math.abs(x / step - Math.round(x / step)) * step <= Math.max(0.01, 0.02 * step));
  const candidates = [...(opts.stepHints ?? []), ...(Number.isFinite(minGap) ? [minGap] : [])];
  let step = candidates.find((s) => Number.isFinite(s) && fits(Math.abs(s)));
  if (step === undefined) {
    if (distinct.length > 1) {
      throw new Error('The slices of this DICOM-SEG are not evenly spaced, so it cannot be placed on the image.');
    }
    step = opts.stepHints?.find((s) => Number.isFinite(s) && s > 0) ?? 1;
  }
  step = Math.abs(step);
  const depth = Math.round(span / step) + 1;
  if (depth > MAX_SLICES) throw new Error('This DICOM-SEG spans more slices than can be read.');
  return {
    geometry: {
      dims: [columns, rows, depth],
      spacing: [ps[1]!, ps[0]!, step],
      origin: [...first] as Vec3,
      direction: [...r, ...c, ...n],
    },
    z: d.map((x) => Math.round((x - d0) / step)),
  };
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
