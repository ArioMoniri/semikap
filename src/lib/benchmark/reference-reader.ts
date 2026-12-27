/**
 * Which reference reader scored a result (issue #188).
 *
 * Before the DICOM-SEG fix (#174, PR #183) a DICOM-SEG reference could be
 * read wrongly without any sign: an 8-bit LABELMAP read as FRACTIONAL, frames
 * placed by order instead of position. Records made by Score cases since
 * carry `case.referenceReader`; an older record whose reference was a DICOM
 * file gets one line in the Leaderboard asking to score it again. Nothing is
 * migrated: old records stay as they were. Pure; tests/reference-reader.test.ts.
 */
import type { BenchmarkRecord } from './types';

/** The reference reader of this version: 2 reads a DICOM-SEG by its type and frame positions (#174). */
export const REFERENCE_READER_VERSION = 2;

export const OLD_DICOM_REFERENCE_LINE =
  'Scored against a DICOM file before the DICOM-SEG fix (#174); if it was a DICOM-SEG, score it again.';

/** The line for a record scored against a DICOM file by a reader before the fix, or null. */
export function oldDicomReferenceLine(r: Pick<BenchmarkRecord, 'case'>): string | null {
  const name = r.case.referenceName;
  if (!name || !name.toLowerCase().endsWith('.dcm')) return null;
  const v = r.case.referenceReader;
  return typeof v === 'number' && v >= REFERENCE_READER_VERSION ? null : OLD_DICOM_REFERENCE_LINE;
}
