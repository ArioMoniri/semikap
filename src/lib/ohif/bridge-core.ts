/**
 * Pure helpers behind the OHIF bridge (no DOM, unit-tested). The bridge
 * itself (bridge.ts) is thin glue over OHIF's window globals.
 */

import type { SamPrompt } from '../sam/types';
import type { VolumeMetadata } from '../../types';
import {
  affineRasToLps,
  geometryFromImagePlanes,
  geometryToAffine,
  type Affine,
  type ImagePlane,
  type Vec3,
  type VolumeGeometry,
} from './geometry';

/** OHIF route segments TAMIAS uses. */
export type OhifMode = 'segmentation' | 'viewer';
export type OhifDataSource = 'dicomjson' | 'idc' | 'dicomlocal';

export const OHIF_ROUTER_BASE = '/ohif';
/** Same-origin path prefix the bridge answers manifest fetches on. */
export const MANIFEST_PREFIX = `${OHIF_ROUTER_BASE}/__tamias__/`;

export interface ViewerPathInput {
  mode: OhifMode;
  dataSource: OhifDataSource;
  studyInstanceUIDs: string[];
  seriesInstanceUIDs?: string[];
  /** Absolute URL of a DICOM-JSON manifest (dicomjson only). */
  manifestUrl?: string;
}

/** Router path (with query) that opens a study in OHIF. */
export function buildViewerPath(input: ViewerPathInput): string {
  const params = new URLSearchParams();
  if (input.manifestUrl) params.set('url', input.manifestUrl);
  params.set('StudyInstanceUIDs', input.studyInstanceUIDs.join(','));
  if (input.seriesInstanceUIDs?.length) {
    params.set('SeriesInstanceUIDs', input.seriesInstanceUIDs.join(','));
    params.set('initialSeriesInstanceUID', input.seriesInstanceUIDs[0]!);
  }
  return `${OHIF_ROUTER_BASE}/${input.mode}/${input.dataSource}?${params.toString()}`;
}

/** A volume read back from OHIF: voxels in OHIF's slice order, LPS geometry. */
export interface OhifVolume extends VolumeGeometry {
  voxels: Float32Array | Int16Array | Uint16Array | Uint8Array | Int32Array;
  displaySetInstanceUID: string;
  imageIds: string[];
  modality?: string;
}

export interface SliceInput {
  plane: ImagePlane;
  pixels: ArrayLike<number>;
  /** True when the loader already applied the modality LUT (rescale). */
  prescaled: boolean;
  slope: number;
  intercept: number;
}

/** Stack per-slice pixel data (already sorted) into one x-fastest volume. */
export function assembleVolume(slices: SliceInput[]): VolumeGeometry & { voxels: Float32Array } {
  const geometry = geometryFromImagePlanes(slices.map((s) => s.plane));
  const [nx, ny, nz] = geometry.dims;
  const per = nx * ny;
  const voxels = new Float32Array(per * nz);
  slices.forEach((s, k) => {
    if (s.pixels.length < per) throw new Error(`Slice ${k} has ${s.pixels.length} pixels, expected ${per}`);
    const base = k * per;
    if (s.prescaled || (s.slope === 1 && s.intercept === 0)) {
      for (let i = 0; i < per; i++) voxels[base + i] = s.pixels[i]!;
    } else {
      for (let i = 0; i < per; i++) voxels[base + i] = s.pixels[i]! * s.slope + s.intercept;
    }
  });
  return { ...geometry, voxels };
}

/** Copy slice k of an x-fastest label volume into `target`. */
export function copyLabelSlice(labels: ArrayLike<number>, dims: Vec3, k: number, target: { [i: number]: number; length: number }): number {
  const per = dims[0] * dims[1];
  if (target.length < per) throw new Error('Labelmap slice is smaller than the volume slice');
  const base = k * per;
  let count = 0;
  for (let i = 0; i < per; i++) {
    const v = labels[base + i]!;
    target[i] = v;
    if (v) count++;
  }
  return count;
}

/**
 * Gather per-slice label arrays into one x-fastest volume. `sliceIndex[s]`
 * gives the volume slice for labelmap slice `s` (-1 = not part of this volume).
 */
export function gatherLabelSlices(
  slices: ArrayLike<number>[],
  sliceIndex: number[],
  dims: Vec3
): Uint8Array | Uint16Array {
  const per = dims[0] * dims[1];
  let max = 0;
  for (const s of slices) for (let i = 0; i < s.length; i++) if (s[i]! > max) max = s[i]!;
  const out = max > 255 ? new Uint16Array(per * dims[2]) : new Uint8Array(per * dims[2]);
  slices.forEach((s, idx) => {
    const k = sliceIndex[idx]!;
    if (k < 0 || k >= dims[2]) return;
    const base = k * per;
    for (let i = 0; i < per; i++) out[base + i] = s[i]!;
  });
  return out;
}

/** Inverse of the voxel→LPS affine for a {@link VolumeGeometry}. */
export function worldToVoxel(g: VolumeGeometry, p: readonly number[]): Vec3 {
  const d = g.direction;
  const rel = [p[0]! - g.origin[0], p[1]! - g.origin[1], p[2]! - g.origin[2]];
  // Directions are orthonormal for DICOM stacks: project onto each axis.
  const proj = (axis: number) => rel[0]! * d[axis * 3]! + rel[1]! * d[axis * 3 + 1]! + rel[2]! * d[axis * 3 + 2]!;
  return [proj(0) / g.spacing[0], proj(1) / g.spacing[1], proj(2) / g.spacing[2]];
}

/**
 * TAMIAS VolumeMetadata for an OHIF volume. srow rows carry the voxel→RAS
 * affine (NIfTI convention) so mask exports line up with the source.
 */
export function volumeMetaFromGeometry(g: VolumeGeometry, dtype: VolumeMetadata['dtype'] = 'float32'): VolumeMetadata {
  const lps = geometryToAffine(g);
  const ras = lps.map((row, r) => (r < 2 ? row.map((v) => (v === 0 ? 0 : -v)) : row));
  const fix = (v: number) => (Object.is(v, -0) ? 0 : v);
  return {
    dims: [...g.dims] as Vec3,
    spacing: [...g.spacing] as Vec3,
    origin: [fix(ras[0]![3]!), fix(ras[1]![3]!), fix(ras[2]![3]!)],
    srowX: ras[0]!.map(fix) as [number, number, number, number],
    srowY: ras[1]!.map(fix) as [number, number, number, number],
    srowZ: ras[2]!.map(fix) as [number, number, number, number],
    dtype,
  };
}

export interface SegmentSpec {
  /** Label value in the label array (== OHIF segment index). */
  index: number;
  label: string;
  /** CSS hex colour. */
  color?: string;
}

/**
 * OHIF segment list for a model's output: every named foreground label from
 * the manifest, plus any label value that occurs in the output unnamed.
 */
export function segmentSpecsFromManifest(
  manifest: { output: { labels: Record<number, string>; colors?: Record<number, string> } },
  labelCounts: Record<number, number> = {}
): SegmentSpec[] {
  const indices = new Set<number>();
  for (const k of Object.keys(manifest.output.labels)) indices.add(Number(k));
  for (const [k, n] of Object.entries(labelCounts)) if (n > 0) indices.add(Number(k));
  return [...indices]
    .filter((i) => Number.isInteger(i) && i > 0)
    .sort((a, b) => a - b)
    .map((index) => {
      const color = manifest.output.colors?.[index];
      return { index, label: manifest.output.labels[index] ?? `Label ${index}`, ...(color ? { color } : {}) };
    });
}

/** '#rrggbb' → [r, g, b, 255]; falls back to a palette colour. */
export function hexToRgba(hex: string | undefined, fallbackIndex = 0): [number, number, number, number] {
  const m = hex?.trim().match(/^#?([0-9a-f]{6})$/i);
  if (m) {
    const n = parseInt(m[1]!, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
  }
  const palette: [number, number, number][] = [
    [230, 25, 75],
    [60, 180, 75],
    [0, 130, 200],
    [245, 130, 48],
    [145, 30, 180],
    [70, 240, 240],
    [240, 50, 230],
    [210, 245, 60],
  ];
  const c = palette[fallbackIndex % palette.length]!;
  return [c[0], c[1], c[2], 255];
}

/** Distinct non-zero label values of a label volume, ascending. */
export function presentLabels(labels: ArrayLike<number>): number[] {
  const seen = new Set<number>();
  for (let i = 0; i < labels.length; i++) if (labels[i]) seen.add(labels[i]!);
  return [...seen].sort((a, b) => a - b);
}

/** An OHIF/cornerstone annotation reduced to what SAM prompts need. */
export interface AnnotationLike {
  annotationUID?: string;
  metadata?: { toolName?: string; referencedImageId?: string };
  data?: { handles?: { points?: number[][] }; label?: string };
}

export type PromptKind = 'point' | 'box';

export interface VoxelPrompt {
  uid: string;
  toolName: string;
  kind: PromptKind;
  /** Slice index in the volume (OHIF order). */
  slice: number;
  /** Point: [i, j]. Box: [iMin, jMin, iMax, jMax]. */
  coords: number[];
  label?: string;
}

const POINT_TOOLS = new Set(['Probe', 'DragProbe', 'ArrowAnnotate', 'CircleScissor']);
const BOX_TOOLS = new Set(['RectangleROI', 'EllipticalROI', 'CircleROI', 'PlanarFreehandROI', 'SplineROI']);

/** Convert point / box annotations to voxel-space prompts on `g`. */
export function annotationsToPrompts(annotations: AnnotationLike[], g: VolumeGeometry): VoxelPrompt[] {
  const out: VoxelPrompt[] = [];
  for (const a of annotations) {
    const toolName = a.metadata?.toolName ?? '';
    const pts = a.data?.handles?.points ?? [];
    if (pts.length === 0) continue;
    const vox = pts.map((p) => worldToVoxel(g, p));
    const slice = Math.round(vox.reduce((s, v) => s + v[2], 0) / vox.length);
    if (slice < 0 || slice >= g.dims[2]) continue;
    const base = { uid: a.annotationUID ?? `${toolName}-${out.length}`, toolName, slice, ...(a.data?.label ? { label: a.data.label } : {}) };
    if (POINT_TOOLS.has(toolName)) {
      // ArrowAnnotate: the arrow tip is the first handle.
      out.push({ ...base, kind: 'point', coords: [Math.round(vox[0]![0]), Math.round(vox[0]![1])] });
    } else if (BOX_TOOLS.has(toolName) && vox.length >= 2) {
      const is = vox.map((v) => v[0]);
      const js = vox.map((v) => v[1]);
      out.push({
        ...base,
        kind: 'box',
        coords: [Math.round(Math.min(...is)), Math.round(Math.min(...js)), Math.round(Math.max(...is)), Math.round(Math.max(...js))],
      });
    }
  }
  return out;
}

/** Annotation labels that mark a point prompt as negative (exclude). */
const NEGATIVE_LABEL = /^\s*(-|neg|negative|exclude|background|bg)\b/i;

/**
 * SAM prompts for one axial slice, in slice pixel coordinates. Point
 * annotations whose label starts with "-", "neg", "exclude" or "background"
 * become negative points.
 */
export function samPromptsForSlice(prompts: VoxelPrompt[], slice: number): SamPrompt[] {
  const out: SamPrompt[] = [];
  for (const p of prompts) {
    if (p.slice !== slice) continue;
    if (p.kind === 'point') {
      out.push({
        kind: 'point',
        xy: [p.coords[0]!, p.coords[1]!],
        label: NEGATIVE_LABEL.test(p.label ?? '') ? 0 : 1,
        axis: 'axial',
      });
    } else {
      out.push({ kind: 'box', xyxy: [p.coords[0]!, p.coords[1]!, p.coords[2]!, p.coords[3]!], axis: 'axial' });
    }
  }
  return out;
}

/** Inverse of a 4×4 affine (Gauss-Jordan with partial pivoting). */
function invertAffine(m: Affine): Affine {
  const a = m.map((row, r) => [...row, ...[0, 1, 2, 3].map((c) => (c === r ? 1 : 0))]);
  for (let c = 0; c < 4; c++) {
    let piv = c;
    for (let r = c + 1; r < 4; r++) if (Math.abs(a[r]![c]!) > Math.abs(a[piv]![c]!)) piv = r;
    if (Math.abs(a[piv]![c]!) < 1e-12) throw new Error('Affine is not invertible');
    [a[c], a[piv]] = [a[piv]!, a[c]!];
    const d = a[c]![c]!;
    for (let k = 0; k < 8; k++) a[c]![k]! /= d;
    for (let r = 0; r < 4; r++) {
      if (r === c) continue;
      const f = a[r]![c]!;
      if (f !== 0) for (let k = 0; k < 8; k++) a[r]![k]! -= f * a[c]![k]!;
    }
  }
  return a.map((row) => row.slice(4));
}

/**
 * Nearest-neighbour resample of a label volume (voxel→RAS affine, NIfTI
 * convention) onto a viewer series grid. Used to bring reference masks read
 * from files into the slice order and orientation OHIF uses.
 */
export function resampleLabelsToGeometry(
  src: { labels: ArrayLike<number>; dims: Vec3; affineRas: Affine },
  target: VolumeGeometry
): Uint8Array | Uint16Array {
  const m = multiply(invertAffine(affineRasToLps(src.affineRas)), geometryToAffine(target));
  const [sx, sy, sz] = src.dims;
  const [tx, ty, tz] = target.dims;
  let wide = false;
  for (let i = 0; i < src.labels.length; i++) if (src.labels[i]! > 255) wide = true;
  const out = wide ? new Uint16Array(tx * ty * tz) : new Uint8Array(tx * ty * tz);
  let o = 0;
  for (let k = 0; k < tz; k++) {
    for (let j = 0; j < ty; j++) {
      const bx = m[0]![1]! * j + m[0]![2]! * k + m[0]![3]!;
      const by = m[1]![1]! * j + m[1]![2]! * k + m[1]![3]!;
      const bz = m[2]![1]! * j + m[2]![2]! * k + m[2]![3]!;
      for (let i = 0; i < tx; i++, o++) {
        const x = Math.round(bx + m[0]![0]! * i);
        const y = Math.round(by + m[1]![0]! * i);
        const z = Math.round(bz + m[2]![0]! * i);
        if (x < 0 || y < 0 || z < 0 || x >= sx || y >= sy || z >= sz) continue;
        out[o] = src.labels[x + sx * (y + sy * z)]!;
      }
    }
  }
  return out;
}

function multiply(a: Affine, b: Affine): Affine {
  return a.map((row) => [0, 1, 2, 3].map((c) => row.reduce((s, v, k) => s + v * b[k]![c]!, 0)));
}
