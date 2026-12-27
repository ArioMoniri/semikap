/**
 * Coordinate frames (#258, decision 3, slice G1): the conversions every
 * importer uses to reach the one canonical frame of `types.ts`, and the
 * spacing that turns a physical tolerance into pixels.
 *
 * The canonical frame: continuous pixels, origin at the top-left corner of
 * the top-left pixel, x right, y down, boxes as corners. Pixel (i, j) covers
 * [i, i + 1) × [j, j + 1), so its centre is (i + 0.5, j + 0.5). Viewers and
 * NIfTI/ITK put the origin at the centre of the first pixel instead; that
 * "centre index" is the canonical coordinate minus 0.5.
 *
 * Pure functions; no I/O.
 */
import type { Affine4x4, Box2D, ImageRef, Tolerance } from './types';

/** How a box file writes its corners: the declared frame (decision 3). */
export interface BoxFrame {
  units: 'px' | 'normalized';
  order: 'xyxy' | 'xywh';
}

/** Four numbers as the frame orders them → corners x0, y0, x1, y1. */
export function toCorners(a: readonly [number, number, number, number], order: BoxFrame['order']): [number, number, number, number] {
  return order === 'xywh' ? [a[0], a[1], a[0] + a[2], a[1] + a[3]] : [a[0], a[1], a[2], a[3]];
}

/** Corners → four numbers in the given order. */
export function fromCorners(b: Box2D, order: BoxFrame['order']): [number, number, number, number] {
  return order === 'xywh' ? [b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0] : [b.x0, b.y0, b.x1, b.y1];
}

/** Digits kept after scaling normalised coordinates: 1e-6 px. */
const SNAP = 1e6;

/**
 * Normalised corners (fractions of the width and height) → pixels. The
 * result is rounded to 1e-6 px, so a normalised file and its pixel twin with
 * up to six decimals give exactly the same numbers (decision 3, acceptance 1).
 */
export function denormalize(c: readonly [number, number, number, number], dims: readonly [number, number]): [number, number, number, number] {
  const [w, h] = dims;
  const s = (v: number) => Math.round(v * SNAP) / SNAP;
  return [s(c[0] * w), s(c[1] * h), s(c[2] * w), s(c[3] * h)];
}

/** Pixel corners → fractions of the width and height. */
export function normalize(c: readonly [number, number, number, number], dims: readonly [number, number]): [number, number, number, number] {
  const [w, h] = dims;
  return [c[0] / w, c[1] / h, c[2] / w, c[3] / h];
}

/** The canonical coordinate of the centre of pixel `i`. */
export const pixelCentre = (i: number): number => i + 0.5;

/** The pixel a canonical coordinate falls in: pixel i holds [i, i + 1). */
export const pixelAt = (x: number): number => Math.floor(x);

/** Canonical (corner-origin) coordinate → centre index (origin at the first pixel's centre). */
export const cornerToCentreIndex = (x: number): number => x - 0.5;

/** Centre index → canonical (corner-origin) coordinate. */
export const centreIndexToCorner = (u: number): number => u + 0.5;

/** The inverse of a 4×4 affine (row-major). Throws when it is singular. */
export function invertAffine(m: Affine4x4): Affine4x4 {
  const a = [...m];
  const inv = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (let c = 0; c < 4; c++) {
    let p = c;
    for (let r = c + 1; r < 4; r++) if (Math.abs(a[r * 4 + c]!) > Math.abs(a[p * 4 + c]!)) p = r;
    if (Math.abs(a[p * 4 + c]!) < 1e-12) throw new Error('The affine cannot be inverted.');
    for (let k = 0; k < 4; k++) {
      [a[c * 4 + k], a[p * 4 + k]] = [a[p * 4 + k]!, a[c * 4 + k]!];
      [inv[c * 4 + k], inv[p * 4 + k]] = [inv[p * 4 + k]!, inv[c * 4 + k]!];
    }
    const d = a[c * 4 + c]!;
    for (let k = 0; k < 4; k++) {
      a[c * 4 + k]! /= d;
      inv[c * 4 + k]! /= d;
    }
    for (let r = 0; r < 4; r++) {
      if (r === c) continue;
      const f = a[r * 4 + c]!;
      for (let k = 0; k < 4; k++) {
        a[r * 4 + k]! -= f * a[c * 4 + k]!;
        inv[r * 4 + k]! -= f * inv[c * 4 + k]!;
      }
    }
  }
  return inv as unknown as Affine4x4;
}

function apply(m: Affine4x4, p: readonly [number, number, number]): [number, number, number] {
  return [0, 1, 2].map((r) => m[r * 4]! * p[0] + m[r * 4 + 1]! * p[1] + m[r * 4 + 2]! * p[2] + m[r * 4 + 3]!) as [number, number, number];
}

/** Continuous voxel index (corner origin) → patient LPS millimetres. */
export const voxelToLps = (ijk: readonly [number, number, number], affineIjkToLps: Affine4x4) => apply(affineIjkToLps, ijk);

/** Patient LPS millimetres → continuous voxel index (corner origin). */
export const lpsToVoxel = (lps: readonly [number, number, number], affineIjkToLps: Affine4x4) => apply(invertAffine(affineIjkToLps), lps);

/** The physical size of one pixel along x and y. */
export interface Spacing {
  x: number;
  y: number;
  unit: 'mm' | 'um';
}

/**
 * The spacing an image carries itself: a series' voxel size from its affine
 * (mm), a slide's mpp (µm). A DICOM instance or an image file carries none
 * here: pass its pixel spacing to {@link toleranceInPixels} yourself.
 */
export function spacingOf(image: ImageRef): Spacing | null {
  if (image.kind === 'slide-level0') return { x: image.mppX, y: image.mppY, unit: 'um' };
  if (image.kind === 'dicom-series') {
    const m = image.affineIjkToLps;
    const col = (c: number) => Math.hypot(m[c]!, m[4 + c]!, m[8 + c]!);
    return { x: col(0), y: col(1), unit: 'mm' };
  }
  return null;
}

/**
 * Why a tolerance cannot be used on an image with this spacing, or null
 * when it can (decision 3: mm needs the pixel spacing, µm the slide's mpp;
 * px only when there is no physical spacing).
 */
export function toleranceProblem(t: Tolerance, spacing: Spacing | null): string | null {
  if (!(Number.isFinite(t.value) && t.value >= 0)) return 'the tolerance is not a number of 0 or more.';
  if (t.unit === 'px') return spacing ? `the image has a physical spacing, so give the tolerance in ${spacing.unit === 'um' ? 'µm' : 'mm'}, not pixels.` : null;
  if (!spacing) return `the image has no physical spacing, so a tolerance in ${t.unit === 'um' ? 'µm' : 'mm'} cannot be used. Give it in pixels.`;
  if (spacing.unit !== t.unit) return `the image's spacing is in ${spacing.unit === 'um' ? 'µm' : 'mm'}, so give the tolerance in ${spacing.unit === 'um' ? 'µm' : 'mm'}.`;
  return null;
}

/** A tolerance in pixels along x and y. Throws the {@link toleranceProblem} when it cannot be used. */
export function toleranceInPixels(t: Tolerance, spacing: Spacing | null): { x: number; y: number } {
  const p = toleranceProblem(t, spacing);
  if (p) throw new Error(`Tolerance: ${p}`);
  if (t.unit === 'px') return { x: t.value, y: t.value };
  return { x: t.value / spacing!.x, y: t.value / spacing!.y };
}

/** Distance between two canonical points in the spacing's unit (decision 3: d = √((Δx·sx)² + (Δy·sy)²)). */
export function physicalDistance(a: { x: number; y: number }, b: { x: number; y: number }, spacing: Spacing): number {
  return Math.hypot((a.x - b.x) * spacing.x, (a.y - b.y) * spacing.y);
}
