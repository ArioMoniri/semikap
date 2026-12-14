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
