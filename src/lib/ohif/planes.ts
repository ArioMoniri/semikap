/**
 * Viewport planes for SAM (pure, unit-tested).
 *
 * SAM is a 2D model. TAMIAS runs it on the plane shown in OHIF's active
 * viewport: axial, coronal or sagittal, whichever voxel axis the camera looks
 * along. Planes are cut from the volume in OHIF's voxel order (the same order
 * labelmaps are written in), so a 2D mask goes back into the 3D labelmap with
 * no resampling. Oblique planes are refused.
 */

import type { SamPrompt, SamPromptAxis } from '../sam/types';
import type { VoxelPrompt } from './bridge-core';
import { worldToVoxel } from './bridge-core';
import type { Vec3, VolumeGeometry } from './geometry';

/** Voxel axis normal to the plane (0 = i / columns, 1 = j / rows, 2 = k / slices). */
export type VoxelAxis = 0 | 1 | 2;

export interface PlaneRef {
  axis: VoxelAxis;
  /** Plane index along `axis`. */
  index: number;
}

export interface ViewPlane extends PlaneRef {
  /** Anatomical name of the plane (from the patient-space normal). */
  orientation: SamPromptAxis;
}

/** |cos| above which a camera normal counts as aligned with a voxel axis. */
const ALIGNED = 0.99;

/**
 * The volume plane a viewport camera shows, or null when the view is oblique
 * to the voxel grid or the focal point lies outside the volume.
 */
export function planeFromCamera(g: VolumeGeometry, viewPlaneNormal: readonly number[], focalPoint: readonly number[]): ViewPlane | null {
  const n = viewPlaneNormal;
  const len = Math.hypot(n[0]!, n[1]!, n[2]!);
  if (!(len > 0)) return null;
  let axis: VoxelAxis = 0;
  let best = -1;
  for (const a of [0, 1, 2] as const) {
    const d = g.direction;
    const c = Math.abs((n[0]! * d[a * 3]! + n[1]! * d[a * 3 + 1]! + n[2]! * d[a * 3 + 2]!) / len);
    if (c > best) {
      best = c;
      axis = a;
    }
  }
  if (best < ALIGNED) return null;
  const index = Math.round(worldToVoxel(g, focalPoint)[axis]);
  if (index < 0 || index >= g.dims[axis]) return null;
  // Patient-space name: LPS x → sagittal, y → coronal, z → axial.
  const ax = [Math.abs(n[0]!), Math.abs(n[1]!), Math.abs(n[2]!)];
  const major = ax.indexOf(Math.max(...ax));
  const orientation: SamPromptAxis = major === 0 ? 'sagittal' : major === 1 ? 'coronal' : 'axial';
  return { axis, index, orientation };
}

/** In-plane axes (u = columns, v = rows of the 2D image) for a plane normal. */
export function inPlaneAxes(axis: VoxelAxis): [VoxelAxis, VoxelAxis] {
  return axis === 0 ? [1, 2] : axis === 1 ? [0, 2] : [0, 1];
}

/** Size of the 2D image of a plane. */
export function planeSize(dims: Vec3, axis: VoxelAxis): { width: number; height: number } {
  const [u, v] = inPlaneAxes(axis);
  return { width: dims[u], height: dims[v] };
}

function planeOffsets(dims: Vec3, plane: PlaneRef): { base: number; du: number; dv: number; width: number; height: number } {
  const [nx, ny, nz] = dims;
  const stride = [1, nx, nx * ny];
  if (plane.index < 0 || plane.index >= dims[plane.axis] || nz < 1) throw new Error('Plane is outside the volume');
  const [u, v] = inPlaneAxes(plane.axis);
  return { base: plane.index * stride[plane.axis]!, du: stride[u]!, dv: stride[v]!, ...planeSize(dims, plane.axis) };
}

/** Cut one plane out of an x-fastest volume (u fastest in the result). */
export function extractPlane(
  vol: { voxels: ArrayLike<number>; dims: Vec3 },
  plane: PlaneRef
): { pixels: Float32Array; width: number; height: number } {
  const { base, du, dv, width, height } = planeOffsets(vol.dims, plane);
  const pixels = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = base + y * dv;
    for (let x = 0; x < width; x++) pixels[x + width * y] = vol.voxels[row + x * du]!;
  }
  return { pixels, width, height };
}

/** Write a 2D mask (non-zero → `value`) into a label volume on `plane`. */
export function insertPlane(
  labels: { [i: number]: number; length: number },
  dims: Vec3,
  plane: PlaneRef,
  mask: ArrayLike<number>,
  value = 1
): void {
  const { base, du, dv, width, height } = planeOffsets(dims, plane);
  if (mask.length !== width * height) throw new Error(`Mask is ${mask.length} pixels, the plane is ${width} × ${height}`);
  for (let y = 0; y < height; y++) {
    const row = base + y * dv;
    for (let x = 0; x < width; x++) labels[row + x * du] = mask[x + width * y] ? value : 0;
  }
}

/** Annotation labels that mark a point prompt as negative (exclude). */
export const NEGATIVE_LABEL = /^\s*(-|neg|negative|exclude|background|bg)\b/i;

/**
 * SAM prompts lying on `plane`, in the plane's pixel coordinates. An
 * annotation is on the plane when all its handles are within half a voxel of
 * it. Point annotations whose label starts with "-", "neg", "exclude" or
 * "background" become negative points.
 */
export function samPromptsForPlane(prompts: VoxelPrompt[], plane: ViewPlane): SamPrompt[] {
  const [u, v] = inPlaneAxes(plane.axis);
  const out: SamPrompt[] = [];
  for (const p of prompts) {
    const pts = p.points;
    if (!pts.length || !pts.every((q) => Math.abs(q[plane.axis] - plane.index) < 0.5)) continue;
    if (p.kind === 'point') {
      out.push({
        kind: 'point',
        xy: [Math.round(pts[0]![u]), Math.round(pts[0]![v])],
        label: NEGATIVE_LABEL.test(p.label ?? '') ? 0 : 1,
        axis: plane.orientation,
      });
    } else {
      const us = pts.map((q) => q[u]);
      const vs = pts.map((q) => q[v]);
      out.push({
        kind: 'box',
        xyxy: [Math.round(Math.min(...us)), Math.round(Math.min(...vs)), Math.round(Math.max(...us)), Math.round(Math.max(...vs))],
        axis: plane.orientation,
      });
    }
  }
  return out;
}

/** Plane indices around `plane` (1, -1, 2, -2, …) up to `radius`, inside the volume. */
export function neighbourPlanes(dims: Vec3, plane: PlaneRef, radius: number): number[] {
  const n = dims[plane.axis];
  const out: number[] = [];
  for (let r = 1; r <= radius; r++) {
    if (plane.index + r < n) out.push(plane.index + r);
    if (plane.index - r >= 0) out.push(plane.index - r);
  }
  return out;
}
