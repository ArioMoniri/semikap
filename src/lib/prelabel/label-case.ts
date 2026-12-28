/**
 * One case of "Label a folder": a NIfTI image in, its mask and labels file
 * out, on the image's OWN grid with the image's own affine, so the mask
 * opened next to its image in any tool lines up.
 *
 * The steps are those of Review › Run on a local NIfTI file
 * (src/components/InferencePanel.tsx), so both give the same labels voxel
 * for voxel (tests/prelabel-review-parity.test.ts):
 *
 *  1. read the file with the reader the viewer uses for a dropped NIfTI
 *     (`readNifti`, src/lib/ohif/volume-readers.ts: scale applied, sform,
 *     else qform, else pixdim);
 *  2. `modelInput`: the voxel order the manifest's `orientation` asks for
 *     (`native`: the file's own order; RAS, LPS…: a permutation and flip);
 *  3. the inference worker's `run`, which resamples to the model's spacing,
 *     normalises, runs (sliding window or whole volume) and brings the labels
 *     back to the grid it was given;
 *  4. the model grid back to the file's grid: the inverse permutation and
 *     flip (exact, no interpolation). Review instead maps the same labels to
 *     the viewer's display grid; both are permutations of one lattice;
 *  5. the saved label mapping, if any, applied by label name exactly as
 *     Review applies it (`applyMapping`, src/lib/labels/mapping.ts); with a
 *     label list in use and no mapping (a one-label model), the labels
 *     matched to the list by name as Review shows them (`schemaSegments`).
 *
 * The labels file gives slice numbers along the viewer's stack, as Review's
 * Export writes them: the file shown as Review converts it (`displayVolume`,
 * src/lib/ohif/nifti-to-dicom.ts) with its slices in the viewer's order (see
 * {@link viewerGeometry}), the grid made by Review's own `measuredGrid` and
 * `gridOnSource`, and the mask's own slices beside them.
 *
 * Checks that make a case fail with a plain reason (and the run go on):
 * the file cannot be read, the image holds values that are not numbers, the
 * model names labels above 255 or returns more than 256 classes (the
 * sliding window refuses those), the result does not fit the image grid.
 *
 * Pure apart from gzip (CompressionStream); the worker is passed in.
 */
import type { Bytes, ModelManifest } from '../../types';
import type { InferenceInputs } from '../../workers/inference.worker';
import { readNifti, type ScalarVolume } from '../ohif/volume-readers';
import { affineRasToLps, cross, dot, geometryFromImagePlanes, sliceGeometry, sliceSpacingWarning, type Affine, type ImagePlane, type Vec3, type VolumeGeometry } from '../ohif/geometry';
import { displayVolume } from '../ohif/nifti-to-dicom';
import { resampleLabelsToGeometry, segmentSpecsFromManifest } from '../ohif/bridge-core';
import { affineSpacing, axisCodes, modelInput, reorientVolume, type ModelInput } from '../inference/orientation';
import { applyMapping, type LeftOut, type MappingRow } from '../labels/mapping';
import type { LabelList } from '../labels/lists';
import { schemaSegments, type LabelSchema } from '../labels/schema';
import type { SegmentLabelRef } from '../labels/dicom';
import { gridOnSource, labelStats, measuredGrid, type LabelStat } from '../export/stats';
import { gzipBytes, writeNifti1Uint8 } from '../export/nifti';
import { buildLabelsSidecar, labelDetails, labelsSidecarJson } from '../export/labels-sidecar';
import type { SegmentOrigin } from '../ohif/seg-provenance';
import { modelRunInputs } from '../inference/run-inputs';
import { maxOf } from '../stats/extent';
import { countImageNonFinite, infiniteImageMessage, MAX_NO_VALUE_FRACTION, mostlyNoValueMessage } from '../inference/non-finite';
import { caseMargin, leastSure, sliceScoresOn, type RunMargins } from '../inference/margins';
import type { CaseMargin } from './report';

/** The model of a run: its file and the manifest this profile added it with. */
export interface PrelabelModel {
  /** SHA-256 of the model file. */
  hash: string;
  bytes: Bytes;
  manifest: ModelManifest;
  /** Ensembles: the members, in manifest order. */
  members?: Bytes[];
}

/** The mapping a run applies: the rows confirmed for this model and list, and the list. */
export interface PrelabelMapping {
  rows: MappingRow[];
  list: LabelList;
}

/** The inference worker's `run`, without progress. */
export type Infer = (inputs: InferenceInputs) => Promise<{ mask: Uint8Array; dims: Vec3; noValueVoxels?: number; margins?: RunMargins }>;

/** Highest label value a one-byte mask holds. */
const MAX_LABEL = 255;


/** The plain reason a model cannot write a one-byte mask, or null. */
export function modelLabelProblem(manifest: Pick<ModelManifest, 'output'>): string | null {
  const values = Object.keys(manifest.output.labels).map(Number).filter((v) => Number.isFinite(v));
  const top = values.length ? maxOf(values) : 0;
  if (top > MAX_LABEL) return `The model names label ${top}; a mask file holds labels 0 to ${MAX_LABEL} only.`;
  return null;
}

const same = (a: Affine, b: Affine, tol: number) => a.every((row, r) => row.every((v, c) => Math.abs(v - b[r]![c]!) <= tol));

/**
 * Labels on the model grid (`input`, from `modelInput`) put back on the
 * image's own grid: the same lattice, axes swapped and flipped back.
 */
function maskOnImageGrid(mask: Uint8Array, input: Pick<ModelInput, 'dims' | 'affineRas'>, image: Pick<ScalarVolume, 'dims' | 'affineRas'>): Uint8Array {
  const n = image.dims[0] * image.dims[1] * image.dims[2];
  if (mask.length !== input.dims[0] * input.dims[1] * input.dims[2] || mask.length !== n) {
    throw new Error('The model’s result does not fit the image grid.');
  }
  const scale = Math.max(maxOf(image.affineRas.slice(0, 3).flat().map(Math.abs)), 1);
  if (input.dims.every((d, i) => d === image.dims[i]) && same(input.affineRas, image.affineRas, 1e-6 * scale)) return mask;
  const back = reorientVolume({ voxels: mask, dims: input.dims, affineRas: input.affineRas }, axisCodes(image.affineRas), (len) => new Uint8Array(len));
  if (!back.dims.every((d, i) => d === image.dims[i]) || !same(back.affineRas, image.affineRas, 1e-4 * scale)) {
    throw new Error('The model’s result could not be put back on the image grid.');
  }
  return back.voxels as Uint8Array;
}

/** Six decimals, as the converted DICOM series writes its geometry (nifti-to-dicom). */
const round6 = (v: number) => {
  const r = Number(v.toFixed(6));
  return Object.is(r, -0) ? 0 : r;
};

/**
 * The viewer's grid for a NIfTI image, as Review › Run maps labels onto it:
 * the file in display order as Review converts it (`displayVolume`), one
 * plane per slice with the geometry the converted series writes, the planes
 * in the order the viewer stacks them, then Review's `geometryFromImagePlanes`.
 *
 * The viewer (OHIF, public/ohif: `sortImagesByPatientPosition`) sorts a
 * series' slices by their position along the normal of the image plane
 * (row × column direction), the furthest first: an axial series head first.
 */
function viewerGeometry(image: Pick<ScalarVolume, 'dims' | 'affineRas'>): { geometry: VolumeGeometry; spacingWarning: string | null } {
  // Only the grid is wanted: one byte per voxel stands in for the image.
  const shown = displayVolume({ dims: image.dims, affineRas: image.affineRas, voxels: new Uint8Array(image.dims[0] * image.dims[1] * image.dims[2]) });
  const [nx, ny, nz] = shown.dims;
  const geo = sliceGeometry(affineRasToLps(shown.affineRas), nz);
  const row = geo.rowCosines.map(round6) as Vec3;
  const col = geo.columnCosines.map(round6) as Vec3;
  const [rowSpacing, colSpacing] = geo.pixelSpacing.map(round6) as [number, number];
  const planes: ImagePlane[] = geo.positions.map((p) => ({
    imagePositionPatient: p.map(round6) as Vec3,
    rowCosines: row,
    columnCosines: col,
    rowPixelSpacing: rowSpacing,
    columnPixelSpacing: colSpacing,
    rows: ny,
    columns: nx,
  }));
  const normal = cross(row, col);
  const ref = planes[0]!.imagePositionPatient;
  const along = (p: ImagePlane) => dot(normal, [p.imagePositionPatient[0] - ref[0], p.imagePositionPatient[1] - ref[1], p.imagePositionPatient[2] - ref[2]]);
  const sorted = planes.map((p) => ({ p, d: along(p) })).sort((a, b) => b.d - a.d).map((x) => x.p);
  return { geometry: geometryFromImagePlanes(sorted), spacingWarning: sliceSpacingWarning(sorted.map((p) => p.imagePositionPatient)) };
}

/** What one case gives. */
export interface CaseResult {
  /** The gzipped NIfTI mask. */
  maskFile: Bytes;
  /** The labels file (tamias.labels.v1), as text. */
  labelsFile: string;
  /** One row per label of the model (or of the mapping), with zero rows kept. */
  stats: LabelStat[];
  /** Model labels the mapping left out, with their voxels. */
  leftOut: LeftOut[];
  /** Voxels of the image that had no value (NaN) and were filled as background (#218); absent when none. */
  noValueVoxels?: number;
  /** With the margin option (#135): the case's margin between the top two class scores, or why there is none. */
  margin?: CaseMargin;
  dims: Vec3;
  affineRas: Affine;
}

/**
 * The case's margins in the record's terms: per case and label, and per slice numbered from 1
 * along the viewer's stack (as the labels file numbers slices). Labels are the model's own.
 */
function caseMarginOf(r: RunMargins, input: Pick<ModelInput, 'dims' | 'affineRas'>, geometry: VolumeGeometry, modelLabels: Readonly<Record<number, string>>): CaseMargin {
  if (!r.available) return { available: false, reason: r.reason };
  const c = caseMargin(r);
  const scores = sliceScoresOn(r.slices, input, geometry);
  const least = scores ? leastSure(scores) : null;
  return {
    available: true,
    mean: c.mean,
    voxels: c.voxels,
    labels: c.labels.map((l) => ({ value: l.value, name: modelLabels[l.value]?.trim() || `Label ${l.value}`, mean: l.mean, voxels: l.voxels })),
    leastSureSlice: least ? least.slice.index + 1 : null,
    slices: scores ? scores.map((s) => ({ slice: s.index + 1, mean: s.mean, voxels: s.voxels })) : null,
  };
}

/**
 * Read, run and write one case. Everything this holds (the volume, the
 * model input, the labels) is released when it returns; only the written
 * files and the table come back.
 */
export async function labelCase(
  bytes: Uint8Array,
  model: PrelabelModel,
  mapping: PrelabelMapping | null,
  infer: Infer,
  appVersion: string,
  /** The active label list's schema, applied by name when there is no mapping (as Review shows a result). */
  schema: LabelSchema | null = null,
  /** Also work out the margin between the top two class scores (#135). */
  margins = false
): Promise<CaseResult> {
  const problem = modelLabelProblem(model.manifest);
  if (problem) throw new Error(problem);
  let image: ScalarVolume;
  try {
    image = await readNifti(bytes);
  } catch (e) {
    // A gzip stream cut short fails without a useful message (Node: none; Chromium: "Failed to fetch").
    const msg = (e as Error).message?.trim().replace(/\.$/, '') ?? '';
    const why = !msg || e instanceof TypeError ? 'it is damaged or cut short' : msg;
    throw new Error(`The file could not be read as a NIfTI image: ${why}.`);
  }
  await breathe();
  // As the inference worker checks it, before the model is loaded: NaN is no value and runs
  // (filled as background, #218); +-Infinity, or an image almost all NaN, stops the case.
  const v: unknown = image.voxels;
  if (v instanceof Float32Array || v instanceof Float64Array) {
    const { nan, infinite } = countImageNonFinite(v);
    if (infinite > 0) throw new Error(infiniteImageMessage(infinite));
    if (nan > MAX_NO_VALUE_FRACTION * v.length) throw new Error(mostlyNoValueMessage(nan));
  }

  const { manifest } = model;
  await breathe();
  const input = modelInput(image, manifest.orientation ?? 'native');
  const res = await infer({
    voxels: input.voxels,
    dims: input.dims,
    spacing: input.spacing,
    origin: input.origin,
    ...modelRunInputs(model),
    ...(margins ? { margins: true } : {}),
  });
  await breathe();
  const onImage = maskOnImageGrid(res.mask, input, image);
  // The values and segments Review gives the same labels (InferencePanel.handleRun).
  const mapped = mapping ? applyMapping(onImage, mapping.rows, mapping.list, manifest.output.labels) : null;
  const named = !mapped && schema ? schemaSegments(onImage, manifest.output.labels, schema, manifest.output.colors) : null;
  const labels: Uint8Array = mapped?.labels ?? named?.labels ?? onImage;
  const segments: { index: number; label: string }[] = mapped?.segments ?? named?.segments ?? segmentSpecsFromManifest(manifest, countValues(onImage));
  const refs = new Map<number, SegmentLabelRef>(mapped ? mapped.segments.map((sg) => [sg.index, { labelListId: sg.labelListId, labelValue: sg.labelValue }]) : []);

  await breathe();
  // Rows as Review's Export counts them: on the viewer's grid, with the file's own steps.
  const { geometry, spacingWarning } = viewerGeometry(image);
  const grid = gridOnSource(measuredGrid(geometry, spacingWarning), image);
  const onViewer = resampleLabelsToGeometry({ labels, dims: image.dims, affineRas: image.affineRas }, geometry);
  const stats = labelStats(onViewer, grid, segments);
  await breathe();
  const onMask = labelStats(labels, { dims: image.dims, spacing: null }, segments);
  await breathe();

  const a = image.affineRas;
  const row = (r: number) => [a[r]![0]!, a[r]![1]!, a[r]![2]!, a[r]![3]!] as [number, number, number, number];
  const spacing = affineSpacing(a);
  const nifti = writeNifti1Uint8({
    mask: labels,
    dims: image.dims,
    spacing,
    origin: [a[0]![3]!, a[1]![3]!, a[2]![3]!],
    srowX: row(0),
    srowY: row(1),
    srowZ: row(2),
    // Where it came from; for an image with no orientation also that, with
    // the mask's header as the image's (#176).
    descrip: maskDescription(manifest),
    ...(image.orientationUnknown ? { orientationUnknown: true } : {}),
  });
  const maskFile = await gzipBytes(nifti);
  const algorithm = { name: manifest.name, version: manifest.version };
  const origins = new Map<number, SegmentOrigin>(stats.map((st) => [st.index, { type: 'AUTOMATIC', algorithm }]));
  const details = labelDetails(segments, {
    schema: mapping?.list.schema ?? schema,
    lists: mapping ? [mapping.list] : [],
    refs,
    ...(manifest.output.colors ? { colors: manifest.output.colors } : {}),
  });
  const labelsFile = labelsSidecarJson(buildLabelsSidecar({ appVersion, grid, stats, mask: { dims: image.dims, stats: onMask }, origins, details }));
  const margin = margins ? caseMarginOf(res.margins ?? { available: false, reason: 'The run gave no class scores.' }, input, geometry, manifest.output.labels) : null;
  return {
    maskFile,
    labelsFile,
    stats,
    leftOut: mapped?.leftOut ?? [],
    ...(res.noValueVoxels ? { noValueVoxels: res.noValueVoxels } : {}),
    ...(margin ? { margin } : {}),
    dims: image.dims,
    affineRas: a,
  };
}

/** Hand the page back between the long steps of a case (each a pass over every voxel), so it stays responsive. */
const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** NIfTI-1 `descrip`: 80 bytes, the last a closing zero. */
const DESCRIP_BYTES = 80;

/**
 * The mask's `descrip` field, so a mask opened later says where it came from:
 * "TAMIAS label mask; model <name> <version>", printable ASCII, cut to fit
 * (79 bytes and a closing zero). The model's name only: nothing of the image.
 */
function maskDescription(manifest: Pick<ModelManifest, 'name' | 'version'>): string {
  return `TAMIAS label mask; model ${manifest.name} ${manifest.version}`.replace(/[^\x20-\x7e]/g, '?').trim().slice(0, DESCRIP_BYTES - 1);
}

function countValues(labels: ArrayLike<number>): Record<number, number> {
  const out: Record<number, number> = {};
  for (let i = 0; i < labels.length; i++) if (labels[i]) out[labels[i]!] = (out[labels[i]!] ?? 0) + 1;
  return out;
}
