// Input checks for the pathology inference worker, so a bad request fails
// with a message that names the problem instead of an ONNX or geotiff error
// deep inside the patch walk.

import type { DisplayRange, MppPair, PathologyManifest, PathologyROI, SlideFile, SlideMetadata, StackView } from '../../types';
import { parsePathologyManifest } from './manifest';

export interface PathologyRunInputs {
  slideBytes: Uint8Array;
  slideName: string;
  /** The other files of a multi-file slide (MRXS data folder). */
  slideFiles?: SlideFile[];
  modelBytes: Uint8Array;
  manifest: PathologyManifest;
  roi: PathologyROI;
  /** Microns per pixel on each axis from a sidecar or entered by the user.
   *  It wins over the file's own value, which may be wrong (#262). */
  mppOverride?: MppPair | null;
  /** Display window for slides with more than 8 bits per sample, so the
   *  model sees what the viewer shows. */
  displayRange?: DisplayRange | null;
  /** DICOMweb servers the page may contact (A3), for a streamed slide. */
  dicomwebServers?: string[];
  /** Channels and focal plane shown (A1), so the model is given them. Checked
   *  against the slide once the worker has opened it. */
  stackView?: StackView | null;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Throws an Error with a user-facing message; returns the manifest
 *  re-validated (it crossed a thread boundary as plain data). */
export function validatePathologyRunInputs(inputs: PathologyRunInputs): PathologyManifest {
  if (!inputs || typeof inputs !== 'object') throw new Error('Inference request is empty.');
  if (!(inputs.slideBytes instanceof Uint8Array) || inputs.slideBytes.byteLength === 0) {
    throw new Error('Inference request has no slide data. Open the slide again.');
  }
  if (typeof inputs.slideName !== 'string' || inputs.slideName.length === 0) {
    throw new Error('Inference request has no slide name.');
  }
  if (
    inputs.slideFiles !== undefined &&
    !(
      Array.isArray(inputs.slideFiles) &&
      inputs.slideFiles.every((f) => typeof f?.path === 'string' && f.bytes instanceof Uint8Array)
    )
  ) {
    throw new Error('Inference request has unreadable slide files. Open the slide again.');
  }
  if (!(inputs.modelBytes instanceof Uint8Array) || inputs.modelBytes.byteLength === 0) {
    throw new Error('Inference request has no model data. Load the model again.');
  }
  let manifest: PathologyManifest;
  try {
    manifest = parsePathologyManifest(inputs.manifest);
  } catch (e) {
    throw new Error(`Inference request has an invalid manifest: ${(e as Error).message}`);
  }
  const { roi } = inputs;
  if (
    !roi ||
    ![roi.x, roi.y, roi.width, roi.height].every(finite) ||
    roi.width <= 0 ||
    roi.height <= 0
  ) {
    throw new Error('Inference region must have finite coordinates and a positive size.');
  }
  const mpp = inputs.mppOverride;
  if (mpp !== undefined && mpp !== null && !(finite(mpp?.x) && mpp.x > 0 && finite(mpp.y) && mpp.y > 0)) {
    throw new Error('Slide resolution must be a positive number of µm per pixel.');
  }
  const range = inputs.displayRange;
  if (range && !(finite(range.low) && finite(range.high) && range.high > range.low)) {
    throw new Error('Display window needs a finite minimum below its maximum.');
  }
  return manifest;
}

/** The resolution a run uses on each axis: the one given with the request
 *  (sidecar or entered by the user) over the file's own, which the user may
 *  have corrected (#262). Pixels need not be square (#282). Null when
 *  neither gives one. */
export function runSlideMpp(
  meta: Pick<SlideMetadata, 'mppX' | 'mppY'>,
  override: MppPair | null | undefined
): MppPair | null {
  if (override) return { x: override.x, y: override.y };
  if (meta.mppX === null) return null;
  return { x: meta.mppX, y: meta.mppY ?? meta.mppX };
}
