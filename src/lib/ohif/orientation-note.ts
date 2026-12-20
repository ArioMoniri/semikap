/**
 * Shown on a study, and written into the series and the exports made from
 * it, when a NIfTI file does not say how it is oriented (sform and qform
 * codes both 0, issue #176). Kept apart from the converter so the shell can
 * show it without loading the DICOM writer.
 */
export const ORIENTATION_UNKNOWN_WARNING =
  'This file has no orientation. It is shown the way FSL and nibabel read it; left/right or front/back may be wrong.';
