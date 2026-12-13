import { describe, expect, it } from 'vitest';
import * as dcmjsNs from 'dcmjs';
import { volumeToDicomSeries, chooseStorage } from '../src/lib/ohif/nifti-to-dicom';
import type { ScalarVolume } from '../src/lib/ohif/volume-readers';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const dcmjs = dcmjsNs as any;

function readBack(bytes: Uint8Array) {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const msg = dcmjs.data.DicomMessage.readFile(ab);
  return dcmjs.data.DicomMetaDictionary.naturalizeDataset(msg.dict);
}

let n = 0;
const uid = () => `2.25.${++n}`;

function vol(voxels: ScalarVolume['voxels'], dims: [number, number, number], affineRas: number[][]): ScalarVolume {
  return { voxels, dims, affineRas: [...affineRas, [0, 0, 0, 1]] };
}

describe('chooseStorage', () => {
  it('keeps int16-range integers unscaled', () => {
    expect(chooseStorage(new Int16Array([-1024, 3000]))).toMatchObject({ signed: true, slope: 1, intercept: 0 });
  });
  it('uses unsigned 16-bit for large positive integers', () => {
    expect(chooseStorage(new Uint16Array([0, 60000]))).toMatchObject({ signed: false, slope: 1, intercept: 0 });
  });
  it('rescales floats into int16 with slope/intercept', () => {
    const s = chooseStorage(new Float32Array([-1.5, 0.25, 2.5]));
    expect(s.signed).toBe(true);
    expect(s.slope).not.toBe(1);
    for (const v of [-1.5, 0.25, 2.5]) {
      const stored = Math.round((v - s.intercept) / s.slope);
      expect(stored).toBeGreaterThanOrEqual(-32768);
      expect(stored).toBeLessThanOrEqual(32767);
      expect(Math.abs(stored * s.slope + s.intercept - v)).toBeLessThan(1e-3);
    }
  });
});

describe('volumeToDicomSeries', () => {
  it('canonical RAS NIfTI → LPS geometry in display order, consistent UIDs, pixel round-trip', () => {
    const dims: [number, number, number] = [3, 2, 2];
    const voxels = new Int16Array([-1000, 0, 1, 2, 3, 4, 10, 11, 12, 13, 14, 1500]);
    const series = volumeToDicomSeries(
      vol(voxels, dims, [
        [0.8, 0, 0, -50],
        [0, 0.9, 0, -60],
        [0, 0, 2.5, 70],
      ]),
      { name: 'ct.nii.gz', modality: 'CT', uid }
    );
    expect(series.instances).toHaveLength(2);
    const [a, b] = series.instances.map((i) => readBack(i.bytes));
    for (const ds of [a, b]) {
      expect(ds.StudyInstanceUID).toBe(series.studyInstanceUID);
      expect(ds.SeriesInstanceUID).toBe(series.seriesInstanceUID);
      expect(ds.FrameOfReferenceUID).toBe(series.frameOfReferenceUID);
      expect(ds.Modality).toBe('CT');
      expect(ds.SOPClassUID).toBe('1.2.840.10008.5.1.4.1.1.2');
      expect(ds.Rows).toBe(2);
      expect(ds.Columns).toBe(3);
      // Stored in display order (issue #150): i and j of a RAS file are both
      // reversed, so rows run to the patient's left and columns to posterior,
      // as a scanner writes axial slices (A at the top, R on screen left).
      expect(ds.ImageOrientationPatient).toEqual([1, 0, 0, 0, 1, 0]);
      expect(ds.PixelSpacing).toEqual([0.9, 0.8]);
      expect(ds.SliceThickness).toBeCloseTo(2.5);
      expect(ds.RescaleSlope).toBe(1);
      expect(ds.RescaleIntercept).toBe(0);
      expect(ds.PixelRepresentation).toBe(1);
    }
    expect(a.SOPInstanceUID).not.toBe(b.SOPInstanceUID);
    // First stored voxel = file voxel (2, 1, k): RAS (-48.4, -59.1, z) = LPS (48.4, 59.1, z).
    expect(a.ImagePositionPatient).toEqual([48.4, 59.1, 70]);
    expect(b.ImagePositionPatient).toEqual([48.4, 59.1, 72.5]);
    expect(a.InstanceNumber).toBe(1);
    expect(b.InstanceNumber).toBe(2);
    const px = new Int16Array(b.PixelData[0]);
    // File slice 1 is [10 11 12 / 13 14 1500] (i fastest); both axes reversed.
    expect(Array.from(px)).toEqual([1500, 14, 13, 12, 11, 10]);
  });

  it('oblique + flipped-k affine: IOP from the display-order i/j columns, positions follow k', () => {
    const c = Math.cos(Math.PI / 6);
    const s = Math.sin(Math.PI / 6);
    const series = volumeToDicomSeries(
      vol(new Float32Array(2 * 2 * 3).fill(0.5), [2, 2, 3], [
        [c, -s, 0, 0],
        [s, c, 0, 0],
        [0, 0, -2, 10],
      ]),
      { name: 'mr.nii', modality: 'MR', uid }
    );
    const ds = series.instances.map((i) => readBack(i.bytes));
    // The file's i (mostly R) and j (mostly A) are reversed for display;
    // RAS→LPS then negates x and y: row = (c, s, 0), column = (-s, c, 0).
    const iop = ds[0].ImageOrientationPatient as number[];
    const expected = [c, s, 0, -s, c, 0];
    iop.forEach((v, i) => expect(v).toBeCloseTo(expected[i]!, 5));
    expect(ds[2].ImagePositionPatient[2]).toBeCloseTo(6);
    expect(ds[0].SOPClassUID).toBe('1.2.840.10008.5.1.4.1.1.4');
    expect(ds[0].Modality).toBe('MR');
    // Float data is rescaled: stored * slope + intercept ≈ 0.5.
    const px = new Int16Array(ds[1].PixelData[0]);
    expect(px[0]! * ds[1].RescaleSlope + ds[1].RescaleIntercept).toBeCloseTo(0.5, 3);
  });

  it('returns DICOM-JSON metadata without pixel data', () => {
    const series = volumeToDicomSeries(
      vol(new Uint8Array([1, 2, 3, 4]), [2, 2, 1], [
        [1, 0, 0, 0],
        [0, 1, 0, 0],
        [0, 0, 1, 0],
      ]),
      { name: 'x.nrrd', uid }
    );
    const md = series.instances[0]!.metadata;
    expect(md.PixelData).toBeUndefined();
    expect(md.SOPInstanceUID).toBeTruthy();
    // Identity (RAS) affine: display order starts at file voxel (1, 1, 0), RAS (1, 1, 0) = LPS (-1, -1, 0).
    expect(md.ImagePositionPatient).toEqual([-1, -1, 0]);
    expect(md.SeriesDescription).toBe('x.nrrd');
  });

  it('leaves the study date empty: a NIfTI / NRRD file records none, and today is not when it was acquired', () => {
    const one = vol(new Uint8Array([1, 2, 3, 4]), [2, 2, 1], [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
    ]);
    const md = volumeToDicomSeries(one, { name: 'x.nii', uid }).instances[0]!.metadata;
    expect(md).toMatchObject({ StudyDate: '', SeriesDate: '', StudyTime: '' });
    const back = readBack(volumeToDicomSeries(one, { name: 'x.nii', uid }).instances[0]!.bytes);
    expect(back.StudyDate ?? '').toBe('');
    expect(volumeToDicomSeries(one, { name: 'x.nii', uid, date: '20240102' }).instances[0]!.metadata.StudyDate).toBe('20240102');
  });
});

describe('initial window of converted series', () => {
  const I = [
    [1, 0, 0, 0],
    [0, 1, 0, 0],
    [0, 0, 1, 0],
  ];
  const windowOf = (voxels: ScalarVolume['voxels'], modality: 'CT' | 'MR') => {
    const md = volumeToDicomSeries(vol(voxels, [2, 2, 1], I), { name: 'x.nii', uid, modality }).instances[0]!.metadata;
    return [Number(md.WindowCenter), Number(md.WindowWidth)];
  };

  it('gives CT in Hounsfield units a soft-tissue window', () => {
    expect(windowOf(new Int16Array([-1000, 0, 40, 1200]), 'CT')).toEqual([40, 400]);
  });

  it('windows a CT without HU values (all >= 0, like CT_AVM) and MR to their data range', () => {
    expect(windowOf(new Float32Array([0, 100, 300, 563]), 'CT')).toEqual([281.5, 563]);
    expect(windowOf(new Uint8Array([10, 20, 30, 110]), 'MR')).toEqual([60, 100]);
  });
});

describe('modality and image type of converted series', () => {
  it('guesses CT from Hounsfield-like data or a CT file name, MR otherwise', async () => {
    const { guessModality } = await import('../src/lib/ohif/nifti-to-dicom');
    const hu = Float32Array.from({ length: 1000 }, (_, i) => i - 1000);
    const positive = Uint8Array.from({ length: 1000 }, (_, i) => i % 256);
    expect(guessModality(hu)).toBe('CT');
    // uint8 CT exports (no negative values) are recognised by name.
    expect(guessModality(positive, 'CT_AVM.nii.gz')).toBe('CT');
    expect(guessModality(positive, 'patient3_ct-chest.nrrd')).toBe('CT');
    expect(guessModality(positive, 'sub-01_T1w.nii.gz')).toBe('MR');
    expect(guessModality(positive, 'scan.nii')).toBe('MR');
    // The name does not override clearly Hounsfield data.
    expect(guessModality(hu, 'brain_mri.nii')).toBe('CT');
  });

  it('sets ImageType value 3 from the slice orientation', () => {
    const typeOf = (affineRas: number[][]) =>
      volumeToDicomSeries(vol(new Int16Array(8), [2, 2, 2], affineRas), { name: 'x.nii', modality: 'MR', uid }).instances[0]!
        .metadata.ImageType;
    expect(typeOf([[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]])).toEqual(['DERIVED', 'SECONDARY', 'AXIAL']);
    // Slices stacked along y: coronal; along x: sagittal.
    expect(typeOf([[1, 0, 0, 0], [0, 0, 1, 0], [0, 1, 0, 0]])).toEqual(['DERIVED', 'SECONDARY', 'CORONAL']);
    expect(typeOf([[0, 0, 1, 0], [1, 0, 0, 0], [0, 1, 0, 0]])).toEqual(['DERIVED', 'SECONDARY', 'SAGITTAL']);
    const c = Math.SQRT1_2;
    expect(typeOf([[1, 0, 0, 0], [0, c, c, 0], [0, -c, c, 0]])).toEqual(['DERIVED', 'SECONDARY', 'OBLIQUE']);
  });
});
