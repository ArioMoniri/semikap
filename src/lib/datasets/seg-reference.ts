/**
 * Whether a DICOM-SEG picked as an Evaluate reference was made for the series
 * open in the viewer. Its frames are placed by their patient positions
 * (dicom-seg-import.ts, issue #174), which only mean the same thing in the
 * same frame of reference, so a SEG of another series (or of a NIfTI file as
 * an earlier TAMIAS version stored it, before issue #150) would be scored
 * against the wrong voxels without any sign of it.
 */
import { parseDicomPart10 } from '../ohif/dicom-json';

export interface OpenSeries {
  seriesInstanceUID: string;
  /** Unknown (viewer not ready) means: not checked. */
  frameOfReferenceUID?: string;
}

function referencedSeriesUIDs(md: Record<string, unknown>): string[] {
  const seq = md.ReferencedSeriesSequence;
  const items = Array.isArray(seq) ? seq : seq && typeof seq === 'object' ? [seq] : [];
  return items
    .map((it) => (it as { SeriesInstanceUID?: unknown }).SeriesInstanceUID)
    .filter((u): u is string => typeof u === 'string' && u.length > 0);
}

/**
 * A plain message when the SEG cannot be placed on the open series, else
 * null. Files that are not DICOM-SEG, and fields the SEG leaves out, pass.
 */
export function segReferenceProblem(bytes: Uint8Array, open: OpenSeries): string | null {
  let md: Record<string, unknown>;
  try {
    md = parseDicomPart10(bytes);
  } catch {
    return null;
  }
  if (md.Modality !== 'SEG') return null;
  const refs = referencedSeriesUIDs(md);
  if (refs.length > 0 && !refs.includes(open.seriesInstanceUID)) {
    return (
      'This DICOM-SEG was made for another series, not the one open in the viewer, so it cannot be used as its reference. ' +
      'Open the series it was made for (for a NIfTI file saved before this version: the "Converted DICOM series" zip saved with it).'
    );
  }
  const frame = typeof md.FrameOfReferenceUID === 'string' ? md.FrameOfReferenceUID : '';
  if (frame && open.frameOfReferenceUID && frame !== open.frameOfReferenceUID) {
    return 'This DICOM-SEG is in another frame of reference than the series open in the viewer, so its voxels cannot be matched to it.';
  }
  return null;
}

type Grid = { dims: readonly number[]; affineRas: number[][]; orientationUnknown?: true };

/**
 * A NIfTI mask picked as an Evaluate reference for an image with no
 * orientation (sform and qform codes 0, #176), saved by an earlier TAMIAS
 * version: those wrote the old guess for such an image (RAS, origin at the
 * first voxel) as the mask's sform, while the image now opens the way FSL
 * and nibabel read it, so the mask would be scored mirrored against it. A
 * plain message then, else null.
 */
export function legacyNoOrientationMaskProblem(mask: Grid, image: Grid | null): string | null {
  if (!image?.orientationUnknown || mask.orientationUnknown) return null;
  if (!mask.dims.every((d, i) => d === image.dims[i])) return null;
  const a = image.affineRas;
  const spacing = [0, 1, 2].map((c) => Math.hypot(a[0]![c]!, a[1]![c]!, a[2]![c]!));
  const tol = 1e-4 * Math.max(1, spacing[0]!, spacing[1]!, spacing[2]!);
  const oldGuess = [0, 1, 2].every((r) => [0, 1, 2, 3].every((c) => Math.abs(mask.affineRas[r]![c]! - (r === c ? spacing[r]! : 0)) <= tol));
  if (!oldGuess) return null;
  return (
    'This mask was saved by an earlier version of TAMIAS from a file with no orientation and may be mirrored against it, so it was not used. ' +
    'Make the mask again in this version.'
  );
}
