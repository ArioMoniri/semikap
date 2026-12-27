import { describe, expect, it } from 'vitest';
import { OLD_DICOM_REFERENCE_LINE, REFERENCE_READER_VERSION, oldDicomReferenceLine } from '../src/lib/benchmark/reference-reader';
import type { BenchmarkCaseRef } from '../src/lib/benchmark/types';

/** Issue #188: results scored against a DICOM file before the DICOM-SEG fix (#174) are flagged. */
const rec = (c: Partial<BenchmarkCaseRef>) => ({ case: { caseId: 'c', imageName: 'c', ...c } });

describe('oldDicomReferenceLine (#188)', () => {
  it('flags a record with a .dcm reference and no reader stamp', () => {
    expect(oldDicomReferenceLine(rec({ referenceName: 'own_seg.dcm' }))).toBe(
      'Scored against a DICOM file before the DICOM-SEG fix (#174); if it was a DICOM-SEG, score it again.'
    );
    expect(oldDicomReferenceLine(rec({ referenceName: 'OWN_SEG.DCM' }))).toBe(OLD_DICOM_REFERENCE_LINE);
  });

  it('does not flag a stamped record', () => {
    expect(oldDicomReferenceLine(rec({ referenceName: 'own_seg.dcm', referenceReader: REFERENCE_READER_VERSION }))).toBeNull();
  });

  it('does not flag a NIfTI reference, stamped or not', () => {
    expect(oldDicomReferenceLine(rec({ referenceName: 'chest_ct_mask.nii.gz' }))).toBeNull();
    expect(oldDicomReferenceLine(rec({ referenceName: 'chest_ct_mask.nii' }))).toBeNull();
    expect(oldDicomReferenceLine(rec({}))).toBeNull();
  });

  it('flags a record stamped by an older reader', () => {
    expect(oldDicomReferenceLine(rec({ referenceName: 'a.dcm', referenceReader: 1 }))).toBe(OLD_DICOM_REFERENCE_LINE);
  });
});
