/**
 * Shown on a study, and written into the series and the exports made from
 * it, when a NIfTI file does not say how it is oriented (sform and qform
 * codes both 0, issue #176). Kept apart from the converter so the shell can
 * show it without loading the DICOM writer.
 */
export const ORIENTATION_UNKNOWN_WARNING =
  'This file has no orientation. It is shown the way FSL and nibabel read it; left/right or front/back may be wrong.';

/** The same note as it fits a NIfTI header's 80-byte description, after what made the file. */
export const ORIENTATION_UNKNOWN_DESCRIP = 'no orientation, read as FSL/nibabel do';

/**
 * A NIfTI description that keeps what made the file ("TAMIAS label mask;
 * model …", cut if need be) and ends with the no-orientation note, all in
 * 79 printable ASCII characters (the field's 80 bytes with its closing zero).
 */
export function descripWithOrientationNote(descrip: string): string {
  const tail = `; ${ORIENTATION_UNKNOWN_DESCRIP}`;
  return `${descrip.replace(/[^\x20-\x7e]/g, '?').trim().slice(0, 79 - tail.length).trimEnd()}${tail}`;
}
