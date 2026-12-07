import { describe, expect, it } from 'vitest';
import { maskExportName, seriesStem } from '../src/lib/export/filenames';

describe('seriesStem', () => {
  it('drops extensions and count suffixes', () => {
    expect(seriesStem('CT_AVM.nii.gz')).toBe('CT_AVM');
    expect(seriesStem('IM0027.dcm (+153 more)')).toBe('IM0027');
    expect(seriesStem('Recon 2: LUNG 1.25mm (133 images)')).toBe('Recon_2_LUNG_1.25mm');
    expect(seriesStem('  ')).toBe('series');
  });
});

describe('maskExportName', () => {
  it('names DICOM-SEG and NIfTI exports the same way, without spaces', () => {
    const base = { series: 'CT_AVM.nii.gz', model: 'Intensity Threshold Test', segmentation: 'Intensity Threshold Test output' };
    expect(maskExportName({ ...base, kind: 'dicom-seg' })).toBe('CT_AVM_Intensity_Threshold_Test_seg.dcm');
    expect(maskExportName({ ...base, kind: 'nifti' })).toBe('CT_AVM_Intensity_Threshold_Test_seg.nii.gz');
  });

  it('falls back to the segmentation label when no model made the mask', () => {
    expect(maskExportName({ series: 'CT chest', model: null, segmentation: 'Segmentation 1', kind: 'dicom-seg' })).toBe(
      'CT_chest_Segmentation_1_seg.dcm'
    );
    expect(maskExportName({ series: 'x', segmentation: '***', kind: 'nifti' })).toBe('x_segmentation_seg.nii.gz');
  });
});
