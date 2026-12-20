import { describe, expect, it } from 'vitest';
import { segDatasetToPart10 } from '../src/lib/ohif/dicom-seg';
import { DICOM_SEG_TYPES, dicomSegSaveOptions, dicomSegTypeOf } from '../src/lib/export/dicom-seg-type';
import { savedLine } from '../src/lib/fs/filesystem';
import { checkDicomSeg } from '../scripts/check-dicom-seg.mjs';

/**
 * #156: the two kinds of DICOM-SEG the Export step writes, the dimension data
 * a label map SEG needs (the viewer leaves it out; highdicom refuses such a
 * file), and the "Saved" line. The files the viewer writes for a real CT are
 * checked end to end in e2e/radiology-seg.spec.ts; this is the shape of the
 * dataset the viewer hands over, on a 2 × 2 grid.
 */

const LABELMAP = '1.2.840.10008.5.1.4.1.1.66.7';

/** A label map SEG dataset as OHIF 3.13's generateSegmentation gives it: binary dimensions, no Frame Content. */
function viewerLabelmap(): Record<string, unknown> {
  const dim = '2.25.11';
  const frame = (z: number) => ({
    PlanePositionSequence: [{ ImagePositionPatient: [-10, -10, z] }],
    DerivationImageSequence: [],
  });
  return {
    _meta: { TransferSyntaxUID: { Value: ['1.2.840.10008.1.2.1'], vr: 'UI' } },
    _vrMap: { PixelData: 'OB' },
    SOPClassUID: LABELMAP,
    SOPInstanceUID: '2.25.1',
    StudyInstanceUID: '2.25.2',
    SeriesInstanceUID: '2.25.3',
    FrameOfReferenceUID: '2.25.4',
    Modality: 'SEG',
    SeriesNumber: 1,
    InstanceNumber: 1,
    ContentLabel: 'SEG',
    SegmentationType: 'LABELMAP',
    BitsAllocated: 8,
    BitsStored: 8,
    HighBit: 7,
    SamplesPerPixel: 1,
    PhotometricInterpretation: 'MONOCHROME2',
    Rows: 2,
    Columns: 2,
    // The viewer writes the slices from the top down.
    NumberOfFrames: 3,
    SegmentSequence: [
      {
        SegmentNumber: 1,
        SegmentLabel: 'Liver',
        SegmentAlgorithmType: 'MANUAL',
        SegmentedPropertyCategoryCodeSequence: [{ CodeValue: 'T-D0050', CodingSchemeDesignator: 'SRT', CodeMeaning: 'Tissue' }],
        SegmentedPropertyTypeCodeSequence: [{ CodeValue: 'T-D0050', CodingSchemeDesignator: 'SRT', CodeMeaning: 'Tissue' }],
      },
    ],
    DimensionOrganizationSequence: [{ DimensionOrganizationUID: dim }],
    DimensionIndexSequence: [
      { DimensionOrganizationUID: dim, DimensionIndexPointer: 0x0062000b, FunctionalGroupPointer: 0x0062000a },
      { DimensionOrganizationUID: dim, DimensionIndexPointer: 0x00200032, FunctionalGroupPointer: 0x00209113 },
    ],
    SharedFunctionalGroupsSequence: [
      {
        PlaneOrientationSequence: [{ ImageOrientationPatient: [1, 0, 0, 0, 1, 0] }],
        PixelMeasuresSequence: [{ PixelSpacing: [1, 1], SliceThickness: 2 }],
      },
    ],
    PerFrameFunctionalGroupsSequence: [frame(4), frame(2), frame(0)],
    ReferencedSeriesSequence: [{ SeriesInstanceUID: '2.25.5', ReferencedInstanceSequence: [] }],
    PixelData: new Uint8Array([1, 0, 0, 1, 1, 1, 0, 0, 0, 0, 0, 1]).buffer,
  };
}

describe('DICOM-SEG type (#156)', () => {
  it('asks the viewer for the classic binary SOP class, uncompressed, or for a label map, RLE', () => {
    expect(dicomSegSaveOptions('binary')).toMatchObject({ sopClassUID: '1.2.840.10008.5.1.4.1.1.66.4', transferSyntaxUID: '1.2.840.10008.1.2.1' });
    expect(dicomSegSaveOptions('labelmap')).toMatchObject({ sopClassUID: LABELMAP, transferSyntaxUID: '1.2.840.10008.1.2.5' });
    expect(dicomSegTypeOf('1.2.840.10008.5.1.4.1.1.66.4')).toBe('binary');
    expect(dicomSegTypeOf(LABELMAP)).toBe('labelmap');
    expect(dicomSegTypeOf('1.2.840.10008.5.1.4.1.1.2')).toBeNull();
    // Classic binary first (the default), one line each on when to use it.
    expect(DICOM_SEG_TYPES.map((t) => t.value)).toEqual(['binary', 'labelmap']);
    for (const t of DICOM_SEG_TYPES) expect(t.hint.length).toBeLessThan(140);
  });

  it('gives a label map SEG one dimension, the position, and each frame its index along the slice normal', () => {
    // Without the fix (a type the fix does not touch), every frame lacks its index.
    const before = viewerLabelmap();
    const raw = checkDicomSeg(segDatasetToPart10(structuredClone({ ...before, SegmentationType: 'LABELMAPX' })));
    expect(raw.problems.filter((p) => p.includes('DimensionIndexValues'))).toHaveLength(3);

    const out = checkDicomSeg(segDatasetToPart10(viewerLabelmap()));
    expect(out.problems).toEqual([]);
    expect(out.type).toBe('labelmap');
    expect(out.segments).toEqual({ '1': { label: 'Liver', voxels: 5 } });
  });

  it('numbers the frames from the lowest position up, whatever order they are written in', async () => {
    const dcmjs = (await import('dcmjs')).default as unknown as {
      data: { DicomMessage: { readFile(b: ArrayBuffer): { dict: object } }; DicomMetaDictionary: { naturalizeDataset(d: object): Record<string, unknown> } };
    };
    const bytes = segDatasetToPart10(viewerLabelmap());
    const ds = dcmjs.data.DicomMetaDictionary.naturalizeDataset(dcmjs.data.DicomMessage.readFile(bytes.buffer).dict);
    const frames = ds.PerFrameFunctionalGroupsSequence as Array<{ FrameContentSequence: { DimensionIndexValues: number } | Array<{ DimensionIndexValues: number }> }>;
    const values = frames.map((f) => [f.FrameContentSequence].flat()[0]!.DimensionIndexValues);
    expect(values).toEqual([3, 2, 1]);
    const dims = [ds.DimensionIndexSequence].flat() as Array<{ DimensionIndexPointer: unknown }>;
    expect(dims).toHaveLength(1);
  });

  it('tells slices less than 1 mm apart apart, and the same slice written with rounding noise as one', async () => {
    const dcmjs = (await import('dcmjs')).default as unknown as {
      data: { DicomMessage: { readFile(b: ArrayBuffer): { dict: object } }; DicomMetaDictionary: { naturalizeDataset(d: object): Record<string, unknown> } };
    };
    const at = (z: number) => ({ PlanePositionSequence: [{ ImagePositionPatient: [-10, -10, z] }], DerivationImageSequence: [] });
    // 0.4 mm and 0.6 mm steps (thin reconstructions), and the middle slice once more, 1e-7 mm off.
    const ds = { ...viewerLabelmap(), PerFrameFunctionalGroupsSequence: [at(1.0), at(0.4 + 1e-7), at(0), at(0.4)], NumberOfFrames: 4 };
    ds.PixelData = new Uint8Array(16).buffer;
    const bytes = segDatasetToPart10(ds);
    const read = dcmjs.data.DicomMetaDictionary.naturalizeDataset(dcmjs.data.DicomMessage.readFile(bytes.buffer).dict);
    const frames = read.PerFrameFunctionalGroupsSequence as Array<{ FrameContentSequence: { DimensionIndexValues: number } | Array<{ DimensionIndexValues: number }> }>;
    expect(frames.map((f) => [f.FrameContentSequence].flat()[0]!.DimensionIndexValues)).toEqual([3, 2, 1, 2]);
  });

  it('leaves a binary SEG as the viewer wrote it', () => {
    const ds = { ...viewerLabelmap(), SOPClassUID: '1.2.840.10008.5.1.4.1.1.66.4', SegmentationType: 'BINARY' };
    const pointers = (x: typeof ds) => (x.DimensionIndexSequence as Array<{ DimensionIndexPointer: number }>).map((d) => d.DimensionIndexPointer);
    const before = pointers(ds);
    segDatasetToPart10(ds);
    expect(pointers(ds)).toEqual(before);
    expect((ds.PerFrameFunctionalGroupsSequence as Array<Record<string, unknown>>).some((f) => 'FrameContentSequence' in f)).toBe(false);
  });
});

describe('the Saved line (#156)', () => {
  it('names the file as saved, with its size', () => {
    expect(savedLine({ name: 'CT_AVM_liver_seg.dcm', via: 'picker', bytes: 1_272_000 })).toBe('Saved CT_AVM_liver_seg.dcm (1.2 MB)');
    expect(savedLine({ name: 'labels.json', via: 'picker', bytes: 900 })).toBe('Saved labels.json (1 KB)');
    expect(savedLine({ name: 'CT_seg.nii.gz', via: 'download', bytes: 40_960 })).toBe('Downloaded CT_seg.nii.gz (40 KB)');
  });
});
