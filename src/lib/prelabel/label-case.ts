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
 *     Review applies it (`applyMapping`, src/lib/labels/mapping.ts).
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
import type { Affine, Vec3 } from '../ohif/geometry';
import { affineSpacing, axisCodes, modelInput, reorientVolume, type ModelInput } from '../inference/orientation';
import { applyMapping, type LeftOut, type MappingRow } from '../labels/mapping';
import type { LabelList } from '../labels/lists';
import { labelStats, type LabelGrid, type LabelStat } from '../export/stats';
import { gzipBytes, writeNifti1Uint8 } from '../export/nifti';
import { buildLabelsSidecar, labelsSidecarJson, type LabelDetail } from '../export/labels-sidecar';
import type { SegmentOrigin } from '../ohif/seg-provenance';

/** The model of a run: its file and the manifest this profile added it with. */
export interface PrelabelModel {
  /** SHA-256 of the model file. */
  hash: string;
  bytes: Bytes;
  manifest: ModelManifest;
}

/** The mapping a run applies: the rows confirmed for this model and list, and the list. */
export interface PrelabelMapping {
  rows: MappingRow[];
  list: LabelList;
}

/** The inference worker's `run`, without progress. */
export type Infer = (inputs: InferenceInputs) => Promise<{ mask: Uint8Array; dims: Vec3 }>;

/** Highest label value a one-byte mask holds. */
const MAX_LABEL = 255;

/** Voxels that are NaN or ±Infinity. */
function nonFiniteVoxels(voxels: ArrayLike<number>): number {
  let n = 0;
  for (let i = 0; i < voxels.length; i++) if (!Number.isFinite(voxels[i]!)) n++;
  return n;
}

/** The plain reason a model cannot write a one-byte mask, or null. */
export function modelLabelProblem(manifest: Pick<ModelManifest, 'output'>): string | null {
  const values = Object.keys(manifest.output.labels).map(Number).filter((v) => Number.isFinite(v));
  const top = values.length ? Math.max(...values) : 0;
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
  const scale = Math.max(...image.affineRas.slice(0, 3).flat().map(Math.abs), 1);
  if (input.dims.every((d, i) => d === image.dims[i]) && same(input.affineRas, image.affineRas, 1e-6 * scale)) return mask;
  const back = reorientVolume({ voxels: mask, dims: input.dims, affineRas: input.affineRas }, axisCodes(image.affineRas), (len) => new Uint8Array(len));
  if (!back.dims.every((d, i) => d === image.dims[i]) || !same(back.affineRas, image.affineRas, 1e-4 * scale)) {
    throw new Error('The model’s result could not be put back on the image grid.');
  }
  return back.voxels as Uint8Array;
}

/** The image's own grid for volumes: its dims, steps and LPS directions. */
function imageGrid(image: Pick<ScalarVolume, 'dims' | 'affineRas'>): LabelGrid {
  const a = image.affineRas;
  const spacing = affineSpacing(a);
  const direction: number[] = [];
  for (let c = 0; c < 3; c++) {
    const lps = [-a[0]![c]!, -a[1]![c]!, a[2]![c]!];
    direction.push(...lps.map((v) => (spacing[c]! > 0 ? v / spacing[c]! || 0 : 0)));
  }
  return { dims: [image.dims[0], image.dims[1], image.dims[2]], spacing, direction };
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
  dims: Vec3;
  affineRas: Affine;
}

/** The labels a case's table lists: the mapping's list labels, or the model's own. */
function segmentsOf(manifest: ModelManifest, mapping: PrelabelMapping | null): { index: number; label: string }[] {
  if (mapping) {
    const names = new Map(mapping.list.schema.labels.map((l) => [l.value, l.name]));
    return [...new Set(mapping.rows.filter((r) => r.from.length > 0 && names.has(r.to)).map((r) => r.to))]
      .sort((a, b) => a - b)
      .map((index) => ({ index, label: names.get(index)! }));
  }
  return Object.entries(manifest.output.labels)
    .map(([k, label]) => ({ index: Number(k), label }))
    .filter((s) => Number.isInteger(s.index) && s.index > 0)
    .sort((a, b) => a.index - b.index);
}

/** Colours for the labels file: the list's under a mapping, else the model's. */
function detailsOf(manifest: ModelManifest, mapping: PrelabelMapping | null): Map<number, LabelDetail> {
  const out = new Map<number, LabelDetail>();
  if (mapping) for (const l of mapping.list.schema.labels) out.set(l.value, { color: l.color });
  else for (const [k, color] of Object.entries(manifest.output.colors ?? {})) out.set(Number(k), { color });
  return out;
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
  appVersion: string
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
  const bad = nonFiniteVoxels(image.voxels);
  if (bad > 0) throw new Error(`The image holds ${bad} voxels that are not numbers; it was not run.`);

  const { manifest } = model;
  const input = modelInput(image, manifest.orientation ?? 'native');
  const res = await infer({
    voxels: input.voxels,
    dims: input.dims,
    spacing: input.spacing,
    origin: input.origin,
    modelBytes: model.bytes,
    manifest,
  });
  const onImage = maskOnImageGrid(res.mask, input, image);
  const mapped = mapping ? applyMapping(onImage, mapping.rows, mapping.list, manifest.output.labels) : null;
  const labels = mapped ? mapped.labels : onImage;

  const grid = imageGrid(image);
  const stats = labelStats(labels, grid, segmentsOf(manifest, mapping));
  const a = image.affineRas;
  const row = (r: number) => [a[r]![0]!, a[r]![1]!, a[r]![2]!, a[r]![3]!] as [number, number, number, number];
  const maskFile = await gzipBytes(
    writeNifti1Uint8({ mask: labels, dims: grid.dims, spacing: grid.spacing!, origin: [a[0]![3]!, a[1]![3]!, a[2]![3]!], srowX: row(0), srowY: row(1), srowZ: row(2) })
  );
  const algorithm = { name: manifest.name, version: manifest.version };
  const origins = new Map<number, SegmentOrigin>(stats.map((s) => [s.index, { type: 'AUTOMATIC', algorithm }]));
  const labelsFile = labelsSidecarJson(buildLabelsSidecar({ appVersion, grid, stats, origins, details: detailsOf(manifest, mapping) }));
  return { maskFile, labelsFile, stats, leftOut: mapped?.leftOut ?? [], dims: grid.dims, affineRas: a };
}
