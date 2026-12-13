import { describe, expect, it } from 'vitest';
import * as dcmjsNs from 'dcmjs';
import { readDicomSeg } from '../src/lib/datasets/dicom-seg-import';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const dcmjs = dcmjsNs as any;
const SEG_STORAGE = '1.2.840.10008.5.1.4.1.1.66.4';

/** A 2 × 2, two-frame 8-bit SEG: frame 1 is segment 1 on slice 1, frame 2 segment 2 on slice 2. */
function segFile(segments: Array<Record<string, unknown>>): Uint8Array {
  const meta = {
    FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
    MediaStorageSOPClassUID: SEG_STORAGE,
    MediaStorageSOPInstanceUID: '2.25.1',
    TransferSyntaxUID: '1.2.840.10008.1.2.1',
    ImplementationClassUID: '2.25.2',
  };
  const dict = new dcmjs.data.DicomDict(dcmjs.data.DicomMetaDictionary.denaturalizeDataset(meta));
  const frame = (segment: number, z: number) => ({
    SegmentIdentificationSequence: [{ ReferencedSegmentNumber: segment }],
    FrameContentSequence: [{ DimensionIndexValues: [segment, z] }],
    // Placed by its position (issue #174): slice z at 3 mm per slice.
    PlanePositionSequence: [{ ImagePositionPatient: [0, 0, 3 * (z - 1)] }],
  });
  dict.dict = dcmjs.data.DicomMetaDictionary.denaturalizeDataset({
    SOPClassUID: SEG_STORAGE,
    SOPInstanceUID: '2.25.1',
    Modality: 'SEG',
    Rows: 2,
    Columns: 2,
    NumberOfFrames: 2,
    BitsAllocated: 8,
    BitsStored: 8,
    HighBit: 7,
    SamplesPerPixel: 1,
    PhotometricInterpretation: 'MONOCHROME2',
    PixelRepresentation: 0,
    SegmentationType: 'FRACTIONAL',
    SegmentSequence: segments,
    SharedFunctionalGroupsSequence: [
      {
        PlaneOrientationSequence: [{ ImageOrientationPatient: [1, 0, 0, 0, 1, 0] }],
        PixelMeasuresSequence: [{ PixelSpacing: [1, 1], SliceThickness: 3 }],
      },
    ],
    PerFrameFunctionalGroupsSequence: [frame(1, 1), frame(2, 2)],
    PixelData: [new Uint8Array([255, 0, 0, 0, 0, 0, 0, 255]).buffer],
    _vrMap: { PixelData: 'OB' },
  });
  return new Uint8Array(dict.write());
}

describe('readDicomSeg', () => {
  it('returns the label volume and the name of each segment', () => {
    const out = readDicomSeg(
      segFile([
        { SegmentNumber: 1, SegmentLabel: 'liver', SegmentAlgorithmType: 'MANUAL' },
        { SegmentNumber: 2, SegmentLabel: ' tumour ', SegmentAlgorithmType: 'MANUAL' },
      ])
    );
    expect(out.dims).toEqual([2, 2, 2]);
    expect(out.spacing).toEqual([1, 1, 3]);
    expect(Array.from(out.mask)).toEqual([1, 0, 0, 0, 0, 0, 0, 2]);
    expect(out.segmentNames).toEqual({ 1: 'liver', 2: 'tumour' });
  });

  it('leaves out segments without a label', () => {
    const out = readDicomSeg(segFile([{ SegmentNumber: 1, SegmentLabel: '' }, { SegmentNumber: 2, SegmentLabel: 'b' }]));
    expect(out.segmentNames).toEqual({ 2: 'b' });
  });
});
