/**
 * RTSTRUCT import through dcmjs, end to end: a structure set written with
 * dcmjs is read back by `readRtStruct` and rasterised onto the reference grid.
 *
 * ContourData is a DS (decimal string) element. dcmjs before 0.52 turned a DS
 * such as "1e999" into Infinity (GHSA-px68-xx5g-48q5); the patched parser
 * returns null. The last test pins that, so a downgrade fails here.
 */
import { describe, expect, it } from 'vitest';
import * as dcmjsNs from 'dcmjs';
import { readRtStruct } from '../src/lib/datasets/rtstruct-import';
import type { Grid } from '../src/lib/datasets/dicom-reconstruct';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const dcmjs = dcmjsNs as any;

const EXPLICIT_VR_LE = '1.2.840.10008.1.2.1';
const RTSTRUCT_SOP_CLASS = '1.2.840.10008.5.1.4.1.1.481.3';

/** Write a DICOM file from naturalized attributes. */
function writeDicom(attrs: Record<string, unknown>): Uint8Array {
  const meta = {
    FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
    MediaStorageSOPClassUID: RTSTRUCT_SOP_CLASS,
    MediaStorageSOPInstanceUID: '2.25.1',
    TransferSyntaxUID: EXPLICIT_VR_LE,
    ImplementationClassUID: '2.25.2',
  };
  const dict = new dcmjs.data.DicomDict(dcmjs.data.DicomMetaDictionary.denaturalizeDataset(meta));
  dict.dict = dcmjs.data.DicomMetaDictionary.denaturalizeDataset(attrs);
  return new Uint8Array(dict.write());
}

/** One square ROI per entry, on axial slice z (mm), as DS strings. */
function rtstruct(rois: { number: number; z: number; square: [number, number, number, number] }[], modality = 'RTSTRUCT'): Uint8Array {
  return writeDicom({
    SOPClassUID: RTSTRUCT_SOP_CLASS,
    SOPInstanceUID: '2.25.1',
    Modality: modality,
    ROIContourSequence: rois.map((r) => {
      const [x0, y0, x1, y1] = r.square;
      const pts = [x0, y0, r.z, x1, y0, r.z, x1, y1, r.z, x0, y1, r.z];
      return {
        ReferencedROINumber: r.number,
        ContourSequence: [{ ContourGeometricType: 'CLOSED_PLANAR', NumberOfContourPoints: 4, ContourData: pts.map(String) }],
      };
    }),
  });
}

const grid: Grid = { origin: [0, 0, 0], spacing: [1, 1, 2], dims: [8, 8, 3] };

function labelAt(mask: ArrayLike<number>, x: number, y: number, z: number): number {
  return mask[z * 64 + y * 8 + x]!;
}

describe('RTSTRUCT import (dcmjs)', () => {
  it('reads contours written by dcmjs and fills each ROI on its slice', () => {
    const r = readRtStruct(
      rtstruct([
        { number: 3, z: 2, square: [1, 1, 4, 4] },
        { number: 5, z: 4, square: [5, 5, 7, 7] },
      ]),
      grid,
    );
    expect(r.dims).toEqual([8, 8, 3]);
    expect(labelAt(r.mask, 2, 2, 1)).toBe(3);
    expect(labelAt(r.mask, 6, 6, 2)).toBe(5);
    expect(labelAt(r.mask, 2, 2, 0)).toBe(0);
    expect(labelAt(r.mask, 6, 6, 1)).toBe(0);
  });

  it('refuses a file that is not an RTSTRUCT, with the reason', () => {
    expect(() => readRtStruct(rtstruct([{ number: 1, z: 0, square: [1, 1, 3, 3] }], 'SEG'), grid)).toThrow(
      'DICOM Modality is "SEG", expected "RTSTRUCT".',
    );
    expect(() => readRtStruct(new Uint8Array([1, 2, 3]), grid)).toThrow(/^Not a valid DICOM file/);
  });

  it('parses an out-of-range decimal string as null, never as Infinity', () => {
    const bytes = writeDicom({
      SOPClassUID: RTSTRUCT_SOP_CLASS,
      SOPInstanceUID: '2.25.1',
      Modality: 'RTSTRUCT',
      ROIContourSequence: [{ ReferencedROINumber: 1, ContourSequence: [{ ContourData: ['1e999', '-1e999', '2.5'] }] }],
    });
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const ds = dcmjs.data.DicomMetaDictionary.naturalizeDataset(dcmjs.data.DicomMessage.readFile(ab).dict);
    expect(ds.ROIContourSequence[0].ContourSequence[0].ContourData).toEqual([null, null, 2.5]);
  });
});
