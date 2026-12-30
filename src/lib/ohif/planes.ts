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
import { maxOf, minOf } from '../stats/extent';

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
 * The voxel axis a view direction looks along and the anatomical name of the
 * planes it shows, or null when the direction is oblique to the voxel grid.
 */
export function normalAxis(g: VolumeGeometry, viewPlaneNormal: readonly number[]): Pick<ViewPlane, 'axis' | 'orientation'> | null {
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
  // Patient-space name: LPS x → sagittal, y → coronal, z → axial.
  const ax = [Math.abs(n[0]!), Math.abs(n[1]!), Math.abs(n[2]!)];
  const major = ax.indexOf(maxOf(ax));
  return { axis, orientation: major === 0 ? 'sagittal' : major === 1 ? 'coronal' : 'axial' };
}

/**
 * The volume plane a viewport camera shows, or null when the view is oblique
 * to the voxel grid or the focal point lies outside the volume.
 */
export function planeFromCamera(g: VolumeGeometry, viewPlaneNormal: readonly number[], focalPoint: readonly number[]): ViewPlane | null {
  const along = normalAxis(g, viewPlaneNormal);
  if (!along) return null;
  const index = Math.round(worldToVoxel(g, focalPoint)[along.axis]);
  if (index < 0 || index >= g.dims[along.axis]) return null;
  return { ...along, index };
}

/** In-plane axes (u = columns, v = rows of the 2D image) for a plane normal. */
function inPlaneAxes(axis: VoxelAxis): [VoxelAxis, VoxelAxis] {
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

/**
 * How a mask is merged into a plane that may already hold labels:
 *
 *  - `fill-empty-and-same`: voxels under the mask that are empty become the
 *    label; nothing else changes. No voxel of any label is ever cleared.
 *  - `replace`: afterwards the label covers exactly the mask on that plane.
 *    Voxels under the mask become the label whatever was there (another
 *    label is overwritten); voxels of the label outside the mask are cleared;
 *    other labels outside the mask stay. An empty mask clears the label.
 */
export type PlaneWriteMode = 'fill-empty-and-same' | 'replace';

/** A label volume kept as one array per slice, the way OHIF keeps a labelmap: `slices[k]` holds slice k, x fastest. */
export type LabelSlices = ReadonlyArray<{ [i: number]: number; length: number } | undefined>;

/**
 * Throws, in plain words, unless `plane` is a whole plane of a grid of
 * `dims`: `axis` 0, 1 or 2 and `index` a whole number inside the grid.
 * A fraction is refused rather than rounded: a write must land on exactly
 * one plane.
 */
/** A value as a message shows it: text in quotes, so "5" does not read as the number 5. */
function shown(v: unknown): string {
  return typeof v === 'string' ? JSON.stringify(v) : String(v);
}

function checkPlane(dims: Vec3, plane: unknown): asserts plane is PlaneRef {
  const p = (plane ?? {}) as { axis?: unknown; index?: unknown };
  if (typeof plane !== 'object' || plane === null) throw new Error('No plane was given (it needs an axis and an index)');
  if (p.axis !== 0 && p.axis !== 1 && p.axis !== 2) throw new Error(`The plane's axis must be 0, 1 or 2 (columns, rows or slices), not ${shown(p.axis)}`);
  if (typeof p.index !== 'number' || !Number.isInteger(p.index)) throw new Error(`The plane index must be a whole number, not ${shown(p.index)}`);
  if (p.index < 0 || p.index >= dims[p.axis]) throw new Error(`Plane ${p.index} is outside the volume (0 to ${dims[p.axis] - 1} along this axis)`);
}

/**
 * Throws, in plain words, unless `mask` is a list of `width × height`
 * numbers, each 0 (outside) or 1 (inside). Anything else (-1, 0.5, 255, NaN,
 * a string) is refused: threshold a probability map before calling.
 */
function checkMask(mask: unknown, width: number, height: number): asserts mask is ArrayLike<number> {
  if (mask === null || typeof mask !== 'object' || typeof (mask as { length?: unknown }).length !== 'number') {
    throw new Error('The mask must be a list of numbers (an array or a typed array), one per pixel of the plane');
  }
  const m = mask as ArrayLike<unknown>;
  if (m.length !== width * height) throw new Error(`Mask is ${m.length} pixels, the plane is ${width} × ${height}`);
  for (let i = 0; i < m.length; i++) {
    const v = m[i];
    if (v !== 0 && v !== 1) throw new Error(`The mask holds ${shown(v)} at pixel ${i}; only 0 (outside) and 1 (inside) are allowed. Threshold it first.`);
  }
}

/**
 * Throws unless `plane` is a whole plane of the grid, `mask` is its size and
 * holds only 0 and 1, and every slice the plane crosses is in `slices`.
 * Changes nothing.
 */
export function checkPlaneWrite(slices: LabelSlices, dims: Vec3, plane: unknown, mask: unknown): asserts plane is PlaneRef {
  checkPlane(dims, plane);
  const { width, height } = planeSize(dims, plane.axis);
  checkMask(mask, width, height);
  checkSlices(slices, dims, plane);
}

/** Throws unless every slice `plane` crosses is in `slices`. */
function checkSlices(slices: LabelSlices, dims: Vec3, plane: PlaneRef): void {
  const per = dims[0] * dims[1];
  // An axial plane lies in one slice; the other two cross every slice.
  const needed = plane.axis === 2 ? [plane.index] : Array.from({ length: dims[2] }, (_, k) => k);
  for (const k of needed) {
    if ((slices[k]?.length ?? 0) < per) throw new Error(`Slice ${k + 1} of the label volume is not available`);
  }
}

/**
 * The voxels a write changed, in the order it changed them: the offset of
 * each in the x-fastest volume, its label before and after. Enough to take
 * the write back exactly (undo: `before`, last change first) or make it
 * again (redo: `after`, first change first), even when planes of one batch
 * cross. Kept in typed arrays: 6 bytes a voxel for 8-bit labels.
 */
export class VoxelChangeLog {
  offsets: Uint32Array;
  before: Uint8Array | Uint16Array | Uint32Array;
  after: Uint8Array | Uint16Array | Uint32Array;
  length = 0;
  constructor(private readonly bytes: 1 | 2 | 4 = 1, capacity = 1024) {
    this.offsets = new Uint32Array(capacity);
    this.before = this.values(capacity);
    this.after = this.values(capacity);
  }
  private values(n: number) {
    return this.bytes === 1 ? new Uint8Array(n) : this.bytes === 2 ? new Uint16Array(n) : new Uint32Array(n);
  }
  push(offset: number, before: number, after: number): void {
    if (this.length === this.offsets.length) {
      const n = this.offsets.length * 2;
      const o = new Uint32Array(n);
      o.set(this.offsets);
      const b = this.values(n);
      b.set(this.before);
      const a = this.values(n);
      a.set(this.after);
      [this.offsets, this.before, this.after] = [o, b, a];
    }
    this.offsets[this.length] = offset;
    this.before[this.length] = before;
    this.after[this.length] = after;
    this.length++;
  }
}

/**
 * Voxels whose label differs after the logged writes from before them. A
 * voxel two planes both wrote counts once, and one written and then put
 * back by a later plane (1 → 3 → 1) does not count.
 */
export function netChangedVoxels(log: VoxelChangeLog): number {
  const first = new Map<number, number>();
  const last = new Map<number, number>();
  for (let i = 0; i < log.length; i++) {
    const o = log.offsets[i]!;
    if (!first.has(o)) first.set(o, log.before[i]!);
    last.set(o, log.after[i]!);
  }
  let n = 0;
  for (const [o, v] of first) if (last.get(o) !== v) n++;
  return n;
}

/**
 * Put the voxels of `log` back as they were before (`undo`) or as the write
 * left them (`redo`), in a label volume kept as one array per slice. Returns
 * the slices touched (for a repaint).
 */
export function replayChanges(slices: LabelSlices, dims: Vec3, log: VoxelChangeLog, undo: boolean): Set<number> {
  const per = dims[0] * dims[1];
  const touched = new Set<number>();
  const n = log.length;
  for (let s = 0; s < n; s++) {
    const j = undo ? n - 1 - s : s;
    const o = log.offsets[j]!;
    const k = Math.floor(o / per);
    const target = slices[k] as { [i: number]: number } | undefined;
    if (!target) continue;
    target[o - k * per] = undo ? log.before[j]! : log.after[j]!;
    touched.add(k);
  }
  return touched;
}

/**
 * Merge a 2D mask (1 = inside, 0 = outside) into one plane of a label volume
 * kept as one array per slice. The mask is the plane's image, row by row
 * ({@link planeSize}). Everything is checked before the first voxel is
 * written ({@link checkPlaneWrite}), so a call that throws has changed
 * nothing. Returns the number of voxels that changed; with `log`, each
 * change is also recorded there.
 */
export function writePlaneIntoSlices(
  slices: LabelSlices,
  dims: Vec3,
  plane: PlaneRef,
  mask: ArrayLike<number>,
  value: number,
  mode: PlaneWriteMode,
  log?: VoxelChangeLog
): number {
  checkPlaneWrite(slices, dims, plane, mask);
  const { base, du, dv, width, height } = planeOffsets(dims, plane);
  const per = dims[0] * dims[1];
  let changed = 0;
  for (let y = 0; y < height; y++) {
    const row = base + y * dv;
    for (let x = 0; x < width; x++) {
      const o = row + x * du;
      const k = Math.floor(o / per);
      const target = slices[k]!;
      const i = o - k * per;
      const current = target[i]!;
      const inside = mask[x + width * y] === 1;
      let next = current;
      if (inside) {
        if (mode === 'replace' || current === 0) next = value;
      } else if (mode === 'replace' && current === value) {
        next = 0;
      }
      if (next !== current) {
        target[i] = next;
        log?.push(o, current, next);
        changed++;
      }
    }
  }
  return changed;
}

/**
 * Cut one plane out of a label volume kept as one array per slice, in the
 * same orientation {@link writePlaneIntoSlices} takes its mask: the plane's
 * image row by row ({@link planeSize}). With `value`, 1 where the voxel holds
 * that label and 0 elsewhere; without, the label values (0 where `keep` says
 * the value is not a segment; 16-bit when the labelmap is). Reads only the
 * voxels of that plane.
 */
export function readPlaneFromSlices(slices: LabelSlices, dims: Vec3, plane: unknown, value?: number, keep?: (v: number) => boolean): Uint8Array | Uint16Array {
  checkPlane(dims, plane);
  checkSlices(slices, dims, plane);
  const { base, du, dv, width, height } = planeOffsets(dims, plane);
  const per = dims[0] * dims[1];
  const wide = value === undefined && ((slices.find((s) => s) as { BYTES_PER_ELEMENT?: number } | undefined)?.BYTES_PER_ELEMENT ?? 1) > 1;
  const out = wide ? new Uint16Array(width * height) : new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = base + y * dv;
    for (let x = 0; x < width; x++) {
      const o = row + x * du;
      const k = Math.floor(o / per);
      const v = slices[k]![o - k * per]!;
      out[x + width * y] = value === undefined ? (v !== 0 && (!keep || keep(v)) ? v : 0) : v === value ? 1 : 0;
    }
  }
  return out;
}

/** Annotation labels that mark a point prompt as negative (exclude). */
const NEGATIVE_LABEL = /^\s*(-|neg|negative|exclude|background|bg)\b/i;

/** A prompt on a plane, with the id of the viewer mark it comes from (to take the mark out again). */
export interface PlanePrompt {
  uid: string;
  kind: 'point' | 'box';
  prompt: SamPrompt;
}

/**
 * SAM prompts lying on `plane`, in the plane's pixel coordinates, each with
 * the viewer id of its mark. An annotation is on the plane when all its
 * handles are within half a voxel of it. Point annotations whose label
 * starts with "-", "neg", "exclude" or "background" become negative points.
 */
export function promptsOnPlane(prompts: VoxelPrompt[], plane: ViewPlane): PlanePrompt[] {
  const [u, v] = inPlaneAxes(plane.axis);
  const out: PlanePrompt[] = [];
  for (const p of prompts) {
    const pts = p.points;
    if (!pts.length || !pts.every((q) => Math.abs(q[plane.axis] - plane.index) < 0.5)) continue;
    if (p.kind === 'point') {
      out.push({
        uid: p.uid,
        kind: 'point',
        prompt: {
          kind: 'point',
          xy: [Math.round(pts[0]![u]), Math.round(pts[0]![v])],
          label: NEGATIVE_LABEL.test(p.label ?? '') ? 0 : 1,
          axis: plane.orientation,
        },
      });
    } else {
      const us = pts.map((q) => q[u]);
      const vs = pts.map((q) => q[v]);
      out.push({
        uid: p.uid,
        kind: 'box',
        prompt: {
          kind: 'box',
          xyxy: [Math.round(minOf(us)), Math.round(minOf(vs)), Math.round(maxOf(us)), Math.round(maxOf(vs))],
          axis: plane.orientation,
        },
      });
    }
  }
  return out;
}

/** The SAM prompts of {@link promptsOnPlane}, without the viewer ids. */
export function samPromptsForPlane(prompts: VoxelPrompt[], plane: ViewPlane): SamPrompt[] {
  return promptsOnPlane(prompts, plane).map((p) => p.prompt);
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
