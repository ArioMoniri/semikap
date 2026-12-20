/**
 * The example comparison made from real images (#155): two test models of
 * the example kit run on the chest CT that comes with the app, through the
 * same "Run on images" path as a person's own files (lib/benchmark/batch-pair).
 * Nothing is downloaded and nothing is made up: the image is the real CT
 * (examples/real), the masks are what the two models give on it, and the
 * scores are counted from those masks. The models are not clinical.
 *
 *  - Model A, "Example model: threshold demo": the kit's threshold graph set
 *    for this CT (examples/offline/threshold_demo_chest.json), over 150 HU.
 *  - Model B, "Example model: vessel band-pass": the kit's band-pass graph
 *    (examples/liver_vessel_band.onnx) set for this CT
 *    (examples/offline/vessel_band_demo_chest.json).
 *  - The reference: the voxels at or over {@link REFERENCE_HU} HU, made here
 *    from the CT's own values. It is not drawn by a person, and every place
 *    that shows the example says so ({@link IMAGE_EXAMPLE_NOTE}).
 */
import { asBytes } from '../../types';
import { parseManifest } from '../inference/manifest';
import { sha256Hex } from '../fs/opfs';
import { bundledModel, bundledStudy } from '../fs/bundled-examples';
import { getEntry } from '../registry/registry';
import { addTaskModel } from '../registry/library-actions';
import { validateOnnx } from '../registry/onnx-validate';
import { useBenchmarkStore } from '../state/benchmarkStore';
import bandUrl from '../../../examples/liver_vessel_band.onnx?url&inline';
import bandManifest from '../../../examples/offline/vessel_band_demo_chest.json';

/** The address that opens it: `#/evaluate/new/review?example=chest-ct`. */
export const IMAGE_EXAMPLE = 'chest-ct';

/** The reference of the example: the voxels at or over this many HU. */
export const REFERENCE_HU = 200;

/** Said wherever the example comparison is offered or shown. */
export const IMAGE_EXAMPLE_NOTE = `Two test models on the chest CT that comes with the app. The reference is the voxels over ${REFERENCE_HU} HU, made by the app, not drawn by a person. Not clinical models.`;

/** The reference mask file's name: paired with the CT by name, as a person's mask would be. */
const REFERENCE_NAME = 'chest_ct_mask.nii.gz';

export interface ImageExample {
  image: File;
  reference: File;
  /** Library hashes of model A and model B, in that order. */
  models: [string, string];
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gzip(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * A uint8 NIfTI-1 mask of the voxels of `nifti` (a .nii.gz of int16 or uint8
 * values) at or over `hu` after its scale: the image's own header (grid and
 * affine), so it lies on the image voxel for voxel.
 */
export async function thresholdMask(nifti: Uint8Array, hu: number): Promise<Uint8Array<ArrayBuffer>> {
  const raw = await gunzip(nifti);
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const n = v.getInt16(42, true) * v.getInt16(44, true) * v.getInt16(46, true);
  const datatype = v.getInt16(70, true);
  if (datatype !== 4 && datatype !== 2) throw new Error('The example scan is not stored as int16 or uint8.');
  const off = v.getFloat32(108, true);
  const slope = v.getFloat32(112, true) || 1;
  const inter = v.getFloat32(116, true);
  const out = new Uint8Array(352 + n);
  out.set(raw.subarray(0, 348));
  const h = new DataView(out.buffer);
  h.setInt16(70, 2, true); // uint8
  h.setInt16(72, 8, true); // bitpix
  h.setFloat32(108, 352, true); // vox_offset
  h.setFloat32(112, 1, true);
  h.setFloat32(116, 0, true);
  for (let i = 0; i < n; i++) {
    const x = (datatype === 2 ? v.getUint8(off + i) : v.getInt16(off + 2 * i, true)) * slope + inter;
    if (x >= hu) out[352 + i] = 1;
  }
  return gzip(out);
}

/** The band-pass model of the kit, set for the chest CT. */
async function bandModel() {
  const resp = await fetch(bandUrl);
  if (!resp.ok) throw new Error('The example model that comes with the app could not be read.');
  const bytes = asBytes(new Uint8Array(await resp.arrayBuffer()));
  const manifest = parseManifest(bandManifest);
  const hash = await sha256Hex(bytes);
  if (manifest.sha256 && manifest.sha256.toLowerCase() !== hash) throw new Error('The example model does not match its manifest.');
  return { bytes, manifest, hash };
}

/**
 * The example's files and models: the two models are added to the profile's
 * Library (once; nothing is downloaded), the CT and its reference are files
 * for "Run on images".
 */
export async function prepareImageExample(profileId: string): Promise<ImageExample> {
  const [a, b, study] = await Promise.all([bundledModel(), bandModel(), bundledStudy()]);
  let added = false;
  for (const m of [a, b]) {
    if (getEntry(profileId, m.hash)) continue;
    await addTaskModel(profileId, { bytes: m.bytes, manifest: m.manifest, validation: validateOnnx(m.bytes), hash: m.hash });
    added = true;
  }
  // Library lists (and the setup's model choices) read the registry again.
  if (added) useBenchmarkStore.getState().bump();
  const reference = await thresholdMask(study.bytes, REFERENCE_HU);
  return {
    image: new File([study.bytes as Uint8Array<ArrayBuffer>], study.name),
    reference: new File([reference], REFERENCE_NAME),
    models: [a.hash, b.hash],
  };
}
