import { describe, expect, it } from 'vitest';
import { randomUid } from '../src/lib/ohif/uids';
import { segDatasetToPart10 } from '../src/lib/ohif/dicom-seg';
import { volumeToDicomSeries } from '../src/lib/ohif/nifti-to-dicom';

const MAX = 2n ** 128n;
const UID_2_25 = /^2\.25\.(0|[1-9]\d*)$/;

/** Every `2.25.` UID in a byte string (as the tester's Python check does). */
function uids225(bytes: Uint8Array): string[] {
  const text = new TextDecoder('latin1').decode(bytes);
  return [...text.matchAll(/2\.25\.\d+/g)].map((m) => m[0]);
}
const valid = (u: string) => UID_2_25.test(u) && u.length <= 64 && BigInt(u.slice(5)) < MAX;

describe('2.25 UIDs (#55)', () => {
  it('are 128-bit integers without leading zeros and at most 64 characters', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i++) {
      const u = randomUid();
      expect(u).toMatch(UID_2_25);
      expect(u.length).toBeLessThanOrEqual(64);
      expect(BigInt(u.slice(5)) < MAX).toBe(true);
      seen.add(u);
    }
    expect(seen.size).toBe(1000);
  });

  it('are random UUIDs: version 4 and the RFC 9562 variant bits set', () => {
    for (let i = 0; i < 200; i++) {
      const n = BigInt(randomUid().slice(5));
      const hex = n.toString(16).padStart(32, '0');
      expect(hex[12]).toBe('4');
      expect(['8', '9', 'a', 'b']).toContain(hex[16]);
    }
  });

  it('replace the out-of-range UIDs dcmjs gives a DICOM-SEG', () => {
    // What dcmjs DicomMetaDictionary.uid() produces: 39 digits, above 2^128.
    const big = (d: string) => `2.25.${d}47434703131799654899738891911212010199`;
    const dimUid = big('6');
    const dataset: Record<string, unknown> = {
      _vrMap: { PixelData: 'OB' },
      SOPClassUID: '1.2.840.10008.5.1.4.1.1.66.4',
      SOPInstanceUID: big('6'),
      StudyInstanceUID: '2.25.72',
      SeriesInstanceUID: big('9'),
      FrameOfReferenceUID: '2.25.74',
      Modality: 'SEG',
      Rows: 2,
      Columns: 2,
      NumberOfFrames: 1,
      DimensionOrganizationSequence: [{ DimensionOrganizationUID: dimUid }],
      DimensionIndexSequence: [
        { DimensionOrganizationUID: dimUid, DimensionIndexPointer: 0x0062000b },
        { DimensionOrganizationUID: dimUid, DimensionIndexPointer: 0x00209157 },
      ],
      ReferencedSeriesSequence: [{ SeriesInstanceUID: '2.25.75', ReferencedInstanceSequence: [] }],
      PixelData: new Uint8Array([0b1111]).buffer,
    };
    const bytes = segDatasetToPart10(dataset);
    const found = uids225(bytes);
    expect(found.length).toBeGreaterThan(5);
    expect(found.filter((u) => !valid(u))).toEqual([]);
    // References to the source series and frame of reference are kept.
    expect(found).toContain('2.25.72');
    expect(found).toContain('2.25.74');
    expect(found).toContain('2.25.75');
    // The three DimensionOrganizationUIDs still agree with each other.
    const dims = new Set(found.filter((u) => !['2.25.72', '2.25.74', '2.25.75'].includes(u)));
    // SOPInstanceUID (twice: file meta + dataset), SeriesInstanceUID, one dimension UID,
    // the implementation class UID.
    expect(dims.size).toBe(4);
  });

  it('are valid in converted NIfTI series without an explicit generator', () => {
    const s = volumeToDicomSeries(
      {
        voxels: new Int16Array(8),
        dims: [2, 2, 2],
        affineRas: [
          [1, 0, 0, 0],
          [0, 1, 0, 0],
          [0, 0, 1, 0],
          [0, 0, 0, 1],
        ],
      },
      { name: 'x.nii', modality: 'CT' }
    );
    for (const inst of s.instances) expect(uids225(inst.bytes).filter((u) => !valid(u))).toEqual([]);
  });
});
