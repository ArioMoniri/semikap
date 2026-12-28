/**
 * Pure helpers behind the OHIF bridge (no DOM, unit-tested). The bridge
 * itself (bridge.ts) is thin glue over OHIF's window globals.
 */

import type { VolumeMetadata } from '../../types';
import {
  affineRasToLps,
  cross,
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

const OHIF_ROUTER_BASE = '/ohif';
/** Same-origin path prefix the bridge answers manifest fetches on. */
const MANIFEST_PREFIX = `${OHIF_ROUTER_BASE}/__tamias__/`;

/**
 * Origin used for local-study manifest URLs when the page itself is not on
 * http(s). OHIF's `dicomjson` data source refuses any other scheme ("Only
 * HTTP(S) URLs are allowed for dynamic datasource configuration"), and the
 * desktop app falls back to `tauri://localhost` when its local port is
 * taken. ohif/tamias-boot.js answers this origin from memory as well, and
 * `.invalid` never resolves, so nothing can reach the network.
 */
const LOCAL_MANIFEST_ORIGIN = 'http://tamias-local.invalid';

/** URL OHIF fetches the in-memory manifest `id` from. */
export function manifestUrlFor(pageOrigin: string, id: string): string {
  const base = /^https?:\/\/[^/]/i.test(pageOrigin) ? pageOrigin : LOCAL_MANIFEST_ORIGIN;
  return `${base}${MANIFEST_PREFIX}${id}.json`;
}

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

/**
 * The segment index cornerstone's labelmap tools paint an unaccepted preview
 * with (LabelmapBaseTool: `previewSegmentIndex = 255` when preview is on).
 * OHIF's AI-assisted labelmap tools (Marker Guided Labelmap, Labelmap Assist;
 * ONNXSegmentationController) write their SAM preview at it, and accepting
 * the preview rewrites those voxels to the active segment's index.
 */
const CORNERSTONE_PREVIEW_SEGMENT_INDEX = 255;

/**
 * Clear the voxels of an unaccepted cornerstone preview from a label volume,
 * in place, unless the segmentation really has a segment 255 (an imported
 * mask can). Returns how many voxels were cleared.
 */
export function dropPreviewLabels(labels: Uint8Array | Uint16Array, segmentIndices: readonly number[]): number {
  if (segmentIndices.includes(CORNERSTONE_PREVIEW_SEGMENT_INDEX)) return 0;
  let cleared = 0;
  for (let i = 0; i < labels.length; i++) {
    if (labels[i] === CORNERSTONE_PREVIEW_SEGMENT_INDEX) {
      labels[i] = 0;
      cleared++;
    }
  }
  return cleared;
}

/** One number the viewer worked out for a measurement. */
export interface MeasurementValue {
  /** Plain name: Length, Width, Area, Mean, SD, Max or Angle. */
  name: string;
  value: number;
  /** As the viewer gives it ("mm", "mm²", "HU"); empty when it gives none. */
  unit: string;
}

/**
 * The text the viewer shows for a measurement. OHIF 3.13 keeps it as
 * `{ primary: string[], secondary: string[] }` (the value, then the series
 * and image number): `text` is every line of `primary`. Older builds kept an
 * array of lines or one string, whose later lines named the series (on a
 * NIfTI, the file name) and the image: only the first line, the value, is
 * kept from those. Anything that is not text or a number is left out, never
 * printed as an object.
 */
export function measurementText(displayText: unknown): { text: string; secondary?: string[] } {
  const lines = (v: unknown): string[] =>
    (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\r?\n/) : [v])
      .filter((x): x is string | number => typeof x === 'string' || typeof x === 'number')
      .map((x) => tidyMeasurementLine(String(x)))
      .filter((x): x is string => x !== null && x.trim() !== '');
  if (displayText && typeof displayText === 'object' && !Array.isArray(displayText)) {
    const { primary, secondary } = displayText as { primary?: unknown; secondary?: unknown };
    return { text: lines(primary).join(' '), ...(secondary === undefined ? {} : { secondary: lines(secondary) }) };
  }
  return { text: lines(displayText)[0] ?? '' };
}

/** A number written out in full: digits, an optional fraction and exponent. */
const NUMBER_TOKEN = /-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi;
/** What JavaScript prints for a number that is not one. */
const NOT_FINITE = /(^|[^A-Za-z])(-?Infinity|NaN)(?![A-Za-z])/;

/**
 * One line of a measurement's text, as a person should read it. While a mark
 * is being drawn the viewer can print raw floating point ("Max:
 * 0.000003000000106112566 HU"): a number with more than three decimals is
 * rounded, to two decimals from 1 up and to three significant digits below.
 * Numbers the viewer writes itself ("46.7 mm", "1104 mm²", "S: 1 I: 114")
 * are left as they are. A line holding NaN or Infinity says nothing and is
 * left out (null).
 */
export function tidyMeasurementLine(line: string): string | null {
  if (NOT_FINITE.test(line)) return null;
  return line.replace(NUMBER_TOKEN, (token) => {
    const fraction = /\.(\d+)/.exec(token)?.[1] ?? '';
    if (fraction.length <= 3 && !/e/i.test(token)) return token;
    const x = Number(token);
    if (!Number.isFinite(x)) return token;
    const rounded = Math.abs(x) >= 1 ? Number(x.toFixed(2)) : Number(x.toPrecision(3));
    // Never an exponent: below a millionth (of a mm or a HU) it is 0.
    return Math.abs(rounded) < 1e-6 ? '0' : String(rounded);
  });
}

/** Which statistics of a measurement are passed on, under which name, and where the viewer keeps each unit. */
const MEASUREMENT_STATS: ReadonlyArray<[field: string, name: string, unitField: string, fallbackUnit?: string]> = [
  ['length', 'Length', 'unit'],
  ['width', 'Width', 'widthUnit'],
  ['area', 'Area', 'areaUnit'],
  ['mean', 'Mean', 'modalityUnit'],
  ['stdDev', 'SD', 'modalityUnit'],
  ['max', 'Max', 'modalityUnit'],
  // Angle and Cobb angle keep the angle in degrees and name no unit.
  ['angle', 'Angle', 'angleUnit', '°'],
];

/**
 * The numbers behind a measurement, from the statistics the viewer keeps per
 * image (or per volume, for a mark drawn on a reformatted view): length and
 * width for line tools; area, mean, SD and max for regions; the angle (in
 * degrees) for the angle and Cobb angle tools. Numbers the viewer
 * has not worked out are left out.
 */
export function measurementValues(stats: unknown): MeasurementValue[] {
  if (!stats || typeof stats !== 'object') return [];
  for (const entry of Object.values(stats as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const values = MEASUREMENT_STATS.flatMap(([field, name, unitField, fallbackUnit = '']) => {
      const value = e[field];
      if (typeof value !== 'number' || !Number.isFinite(value)) return [];
      return [{ name, value, unit: typeof e[unitField] === 'string' ? (e[unitField] as string) : fallbackUnit }];
    });
    if (values.length) return values;
  }
  return [];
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

/**
 * Display name of a DICOM series from its metadata, e.g.
 * "Recon 2: LUNG (CT, series 3)", "MR series 7", "DICOM series".
 */
export function dicomSeriesLabel(s: { SeriesDescription?: unknown; Modality?: unknown; SeriesNumber?: unknown }): string {
  const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
  const desc = text(s.SeriesDescription);
  const modality = text(s.Modality);
  const number = text(s.SeriesNumber);
  const what = [modality, number ? `series ${number}` : modality ? 'series' : ''].filter(Boolean);
  if (!desc) return what.join(' ') || 'DICOM series';
  if (!modality && !number) return desc;
  return `${desc} (${[modality, number ? `series ${number}` : ''].filter(Boolean).join(', ')})`;
}

/** Patient and study text of the open series, for the screen only (never logged or stored). */
export interface StudyText {
  patientId: string;
  studyDescription: string;
  seriesDescription: string;
}

const NOT_IN_FILE = 'not in the file';

/**
 * Patient ID, study and series description of a series from its metadata.
 * A converted NIfTI / NRRD (`converted`) records none of them: what the
 * converter wrote in their place is not shown. Null without a series.
 */
export function studyTextOf(
  ds: { SeriesDescription?: unknown; instance?: Record<string, unknown> } | null | undefined,
  converted: boolean
): StudyText | null {
  if (!ds) return null;
  const text = (v: unknown) => (converted ? '' : typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '') || NOT_IN_FILE;
  return {
    patientId: text(ds.instance?.PatientID),
    studyDescription: text(ds.instance?.StudyDescription),
    seriesDescription: text(ds.SeriesDescription ?? ds.instance?.SeriesDescription),
  };
}

/** What dcmjs writes when a derived series is given no description. */
const GENERIC_DESCRIPTIONS = /^\s*research derived series\s*$/i;
/** What OHIF writes for segments with no algorithm (drawn, or written through the bridge). */
const GENERIC_ALGORITHMS = new Set(['', 'ohif brush']);

/**
 * A better name for a DICOM-SEG / RTSTRUCT series whose SeriesDescription
 * says nothing (empty, or dcmjs's "Research Derived series"): the algorithm
 * that made it (TAMIAS writes the model name), else its segment names. Null
 * when the description is fine or nothing better is known. OHIF names the
 * segmentation it loads from a SEG after the SeriesDescription.
 */
export function annotationSeriesLabel(md: Record<string, unknown>): string | null {
  if (md.Modality !== 'SEG' && md.Modality !== 'RTSTRUCT') return null;
  const desc = typeof md.SeriesDescription === 'string' ? md.SeriesDescription : '';
  if (desc.trim() && !GENERIC_DESCRIPTIONS.test(desc)) return null;
  const seq = md.SegmentSequence ?? md.StructureSetROISequence;
  const items = (Array.isArray(seq) ? seq : seq && typeof seq === 'object' ? [seq] : []) as Record<string, unknown>[];
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const unique = (xs: string[]) => [...new Set(xs.filter(Boolean))];
  const algorithms = unique(items.map((s) => text(s.SegmentAlgorithmName))).filter((a) => !GENERIC_ALGORITHMS.has(a.toLowerCase()));
  if (algorithms.length) return algorithms.join(', ');
  const names = unique(items.map((s) => text(s.SegmentLabel) || text(s.ROIName)));
  if (!names.length) return null;
  return names.length > 3 ? `${names.slice(0, 3).join(', ')} +${names.length - 3} more` : names.join(', ');
}

export interface SegmentSpec {
  /** Label value in the label array (== OHIF segment index). */
  index: number;
  label: string;
  /** CSS hex colour. */
  color?: string;
  /** The label list and label value the segment was made from (Review › Segment), so its export finds the label after a rename. */
  labelListId?: string;
  labelValue?: number;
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

/** A loaded grey-scale image as the viewport shows it, and what its canvas holds. */
export interface DrawnImageInput {
  /** Stored pixel values. */
  pixels: ArrayLike<number>;
  /** The loader already applied slope and intercept. */
  scaled: boolean;
  slope?: number;
  intercept?: number;
  /** The viewport's window, in modality units. */
  voi: { lower: number; upper: number };
  invert?: boolean;
  /** The viewport canvas (or a scaled-down copy of it), RGBA. */
  rgba: ArrayLike<number>;
  /** Share of the canvas the image covers when fitted to it (1 by default): a thin scout covers little. */
  coverage?: number;
}

/** Share of samples (up to about `max`) of `n` items that `hit` accepts. */
function sampledShare(n: number, max: number, hit: (i: number) => boolean): number {
  if (n === 0) return 0;
  const step = Math.max(1, Math.floor(n / max));
  let seen = 0;
  let hits = 0;
  for (let i = 0; i < n; i += step) {
    seen++;
    if (hit(i)) hits++;
  }
  return hits / seen;
}

/**
 * Whether a viewport drew nothing of the image it has loaded: with its window,
 * a fair share of the image would show (brighter than near-black), yet the
 * canvas is all but black. Under load OHIF could finish an open with the image
 * loaded and the viewport never drawing it (#112). A slice that is dark with
 * this window is not judged.
 */
export function looksUndrawn(input: DrawnImageInput): boolean {
  const { pixels, voi, rgba } = input;
  const width = voi.upper - voi.lower;
  if (!(width > 0)) return false;
  const slope = input.scaled ? 1 : (input.slope ?? 1);
  const intercept = input.scaled ? 0 : (input.intercept ?? 0);
  const shows = (i: number) => {
    const level = (pixels[i]! * slope + intercept - voi.lower) / width;
    return (input.invert ? 1 - level : level) > 0.1;
  };
  const expected = sampledShare(pixels.length, 20_000, shows);
  if (expected < 0.02) return false;
  const drawn = sampledShare(Math.floor(rgba.length / 4), 50_000, (p) => rgba[p * 4]! + rgba[p * 4 + 1]! + rgba[p * 4 + 2]! > 30);
  const coverage = input.coverage !== undefined && input.coverage > 0 ? Math.min(1, input.coverage) : 1;
  return drawn < 0.001 * coverage;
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
  /**
   * Annotation handles in continuous voxel coordinates (i, j, k) of the
   * series, in OHIF order. Points use the first handle (the ArrowAnnotate
   * tip); boxes use the extent of all handles in the plane they lie on.
   */
  points: Vec3[];
  label?: string;
}

const POINT_TOOLS = new Set(['Probe', 'DragProbe', 'ArrowAnnotate', 'CircleScissor']);
const BOX_TOOLS = new Set(['RectangleROI', 'EllipticalROI', 'CircleROI', 'PlanarFreehandROI', 'SplineROI']);

/**
 * Convert point / box annotations to voxel-space prompts on `g`. Annotations
 * with a handle outside the volume (other series, other study) are dropped.
 * See planes.ts for projecting them onto the plane SAM runs on.
 */
export function annotationsToPrompts(annotations: AnnotationLike[], g: VolumeGeometry): VoxelPrompt[] {
  const out: VoxelPrompt[] = [];
  const inside = (v: Vec3) => v.every((c, a) => c > -0.5 && c < g.dims[a]! - 0.5);
  for (const a of annotations) {
    const toolName = a.metadata?.toolName ?? '';
    const kind: PromptKind | null = POINT_TOOLS.has(toolName) ? 'point' : BOX_TOOLS.has(toolName) ? 'box' : null;
    const handles = a.data?.handles?.points ?? [];
    if (!kind || handles.length === 0 || (kind === 'box' && handles.length < 2)) continue;
    const points = handles.map((p) => worldToVoxel(g, p).map((c) => Math.round(c * 1e6) / 1e6 + 0) as Vec3);
    if (!points.every(inside)) continue;
    out.push({
      uid: a.annotationUID ?? `${toolName}-${out.length}`,
      toolName,
      kind,
      points,
      ...(a.data?.label ? { label: a.data.label } : {}),
    });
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
 * from files into the slice order and orientation OHIF uses. With `sampled`
 * (one byte per source voxel), every source voxel read is marked 1, so a
 * caller can tell which ones the target grid never reads.
 */
export function resampleLabelsToGeometry(
  src: { labels: ArrayLike<number>; dims: Vec3; affineRas: Affine },
  target: VolumeGeometry,
  sampled?: Uint8Array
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
        const s = x + sx * (y + sy * z);
        out[o] = src.labels[s]!;
        if (sampled) sampled[s] = 1;
      }
    }
  }
  return out;
}

function multiply(a: Affine, b: Affine): Affine {
  return a.map((row) => [0, 1, 2, 3].map((c) => row.reduce((s, v, k) => s + v * b[k]![c]!, 0)));
}

/** What a box drawn on an image needs: its image, its corners (pixels, top-left corner origin, xyxy) and its text. */
export interface DrawnBox {
  slice: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  label: string;
}

const FLAT_PLANE: ImagePlane = {
  imagePositionPatient: [0, 0, 0],
  rowCosines: [1, 0, 0],
  columnCosines: [0, 1, 0],
  rowPixelSpacing: 1,
  columnPixelSpacing: 1,
  rows: 0,
  columns: 0,
};

/** Tool whose annotations the model boxes are drawn as (the viewer's rectangle). */
const MODEL_BOX_TOOL = 'RectangleROI';

/** How continuous pixels of one image map to patient (world) millimetres, for marks drawn on it. */
export interface PixelFrame {
  /** World point of the continuous pixel (x, y), top-left corner origin. */
  at(x: number, y: number): Vec3;
  viewPlaneNormal: Vec3;
  viewUp: Vec3;
  frameOfReferenceUID?: string;
}

/**
 * The pixel frame of an image from its plane. A pixel's centre is at its
 * index, so the corner at continuous pixel (x, y) is at index (x - 0.5,
 * y - 0.5). An image with no patient geometry (DX, CR) is drawn the way the
 * viewer shows one: origin 0, 1 mm pixels, axes x and y.
 */
export function pixelFrame(got: (ImagePlane & { frameOfReferenceUID?: string }) | undefined): PixelFrame {
  const p = got?.imagePositionPatient && got.rowCosines && got.columnCosines ? got : { ...FLAT_PLANE, ...(got?.frameOfReferenceUID ? { frameOfReferenceUID: got.frameOfReferenceUID } : {}) };
  const at = (x: number, y: number): Vec3 => {
    const c = (x - 0.5) * p.columnPixelSpacing;
    const r = (y - 0.5) * p.rowPixelSpacing;
    return [0, 1, 2].map((a) => p.imagePositionPatient[a]! + c * p.rowCosines[a]! + r * p.columnCosines[a]!) as Vec3;
  };
  return {
    at,
    viewPlaneNormal: cross(p.rowCosines, p.columnCosines),
    viewUp: p.columnCosines.map((v) => -v) as Vec3,
    ...(p.frameOfReferenceUID ? { frameOfReferenceUID: p.frameOfReferenceUID } : {}),
  };
}

/** A locked rectangle annotation on an image, corners in its continuous pixels. */
export function rectangleAnnotation(uid: string, imageId: string, f: PixelFrame, b: { x0: number; y0: number; x1: number; y1: number }, label: string): Record<string, unknown> {
  return {
    annotationUID: uid,
    highlighted: false,
    invalidated: true,
    isLocked: true,
    isVisible: true,
    metadata: {
      toolName: MODEL_BOX_TOOL,
      referencedImageId: imageId,
      ...(f.frameOfReferenceUID ? { FrameOfReferenceUID: f.frameOfReferenceUID } : {}),
      viewPlaneNormal: f.viewPlaneNormal,
      viewUp: f.viewUp,
    },
    data: {
      label,
      handles: { points: [f.at(b.x0, b.y0), f.at(b.x1, b.y0), f.at(b.x0, b.y1), f.at(b.x1, b.y1)], activeHandleIndex: null, textBox: { hasMoved: false } },
      cachedStats: {},
    },
  };
}

/**
 * Locked rectangle annotations for model boxes, one per box, on the image
 * each names (`imageIds[slice]`, placed by that image's own plane; see
 * {@link pixelFrame}). World points are LPS mm. `uid(n)` names the nth.
 */
export function boxAnnotations(
  boxes: readonly DrawnBox[],
  imageIds: readonly string[],
  planeOf: (imageId: string) => (ImagePlane & { frameOfReferenceUID?: string }) | undefined,
  uid: (n: number) => string
): Record<string, unknown>[] {
  return boxes.flatMap((b, n) => {
    const imageId = imageIds[b.slice];
    if (!imageId) return [];
    return [rectangleAnnotation(uid(n), imageId, pixelFrame(planeOf(imageId)), b, b.label)];
  });
}
