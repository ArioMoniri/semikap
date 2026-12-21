import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import * as dcmjsNs from 'dcmjs';
import { axisCodes } from '../src/lib/inference/orientation';
import { readNifti } from '../src/lib/ohif/volume-readers';
import { volumeToDicomSeries } from '../src/lib/ohif/nifti-to-dicom';
import { ORIENTATION_UNKNOWN_WARNING } from '../src/lib/ohif/orientation-note';
import type { Affine } from '../src/lib/ohif/geometry';

/**
 * Issue #176: NIfTI files whose header says nothing about orientation
 * (sform_code and qform_code both 0), and very oblique files.
 *
 * The reference answers come from nibabel (tests/fixtures/
 * nibabel-orientation-refs.json, made by scripts/build_orientation_refs.py).
 * The files are the real example chest CT with only its header edited; the
 * voxels are the original's, and each converted series is checked voxel by
 * voxel against where the edited header puts the original's voxels.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const dcmjs = dcmjsNs as any;

interface RefCase {
  affine: number[][];
  codes: string;
  axis?: string;
  degrees?: number;
  of?: string;
}
const refs = JSON.parse(readFileSync('tests/fixtures/nibabel-orientation-refs.json', 'utf8')) as {
  nibabel: string;
  random: RefCase[];
  tilts: RefCase[];
  noOrientation: RefCase & { shape: number[] };
};

const CT = 'examples/real/chest_ct.nii.gz';
const raw = (): Uint8Array => new Uint8Array(gunzipSync(readFileSync(CT)));

/** The chest CT with both orientation codes set to 0 (header edit only). */
function withoutOrientation(): Uint8Array {
  const b = raw();
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  v.setInt16(252, 0, true);
  v.setInt16(254, 0, true);
  return b;
}

/** The chest CT with its sform replaced by `affine` (header edit only). */
function withSform(affine: number[][]): Uint8Array {
  const b = raw();
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) v.setFloat32(280 + 16 * r + 4 * c, affine[r]![c]!, true);
  return b;
}

function rotation(axis: 0 | 1 | 2, degrees: number): number[][] {
  const t = (degrees * Math.PI) / 180;
  const m = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const [a, b] = ([[1, 2], [0, 2], [0, 1]] as const)[axis];
  m[a]![a] = Math.cos(t);
  m[a]![b] = -Math.sin(t);
  m[b]![a] = Math.sin(t);
  m[b]![b] = Math.cos(t);
  return m;
}

function mul(r: number[][], a: Affine): number[][] {
  return [0, 1, 2].map((i) => [0, 1, 2, 3].map((j) => r[i]![0]! * a[0]![j]! + r[i]![1]! * a[1]![j]! + r[i]![2]! * a[2]![j]!));
}

function readBack(bytes: Uint8Array) {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const ds = dcmjs.data.DicomMetaDictionary.naturalizeDataset(dcmjs.data.DicomMessage.readFile(ab).dict);
  const px = ds.PixelData[0] as ArrayBuffer;
  ds.pixels = ds.PixelRepresentation === 1 ? new Int16Array(px) : new Uint16Array(px);
  return ds;
}

const dot = (a: number[], b: number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

/**
 * Every sampled voxel (i, j, k) of the source file is found in the converted
 * series at the world point `affine` · (i, j, k), with the same value.
 */
function expectPlacedBy(series: ReturnType<typeof volumeToDicomSeries>, affine: number[][], dims: number[], voxels: ArrayLike<number>) {
  const slices = series.instances.map((x) => readBack(x.bytes));
  const row = slices[0].ImageOrientationPatient.slice(0, 3) as number[];
  const col = slices[0].ImageOrientationPatient.slice(3, 6) as number[];
  const normal = [row[1]! * col[2]! - row[2]! * col[1]!, row[2]! * col[0]! - row[0]! * col[2]!, row[0]! * col[1]! - row[1]! * col[0]!];
  const along = slices.map((s) => dot(s.ImagePositionPatient, normal));
  let checked = 0;
  for (let k = 0; k < dims[2]!; k += 5)
    for (let j = 0; j < dims[1]!; j += 13)
      for (let i = 0; i < dims[0]!; i += 11) {
        const ras = [0, 1, 2].map((r) => affine[r]![0]! * i + affine[r]![1]! * j + affine[r]![2]! * k + affine[r]![3]!);
        const lps = [-ras[0]!, -ras[1]!, ras[2]!];
        const d = dot(lps, normal);
        const s = along.reduce((best, a, n) => (Math.abs(a - d) < Math.abs(along[best]! - d) ? n : best), 0);
        expect(Math.abs(along[s]! - d)).toBeLessThan(0.01);
        const sl = slices[s];
        const off = [0, 1, 2].map((r) => lps[r]! - sl.ImagePositionPatient[r]);
        const c = dot(off, row) / sl.PixelSpacing[1];
        const rr = dot(off, col) / sl.PixelSpacing[0];
        expect(Math.abs(c - Math.round(c))).toBeLessThan(0.01);
        expect(Math.abs(rr - Math.round(rr))).toBeLessThan(0.01);
        const stored = sl.pixels[Math.round(rr) * sl.Columns + Math.round(c)];
        expect(stored * sl.RescaleSlope + sl.RescaleIntercept).toBe(voxels[i + dims[0]! * (j + dims[1]! * k)]);
        checked++;
      }
  expect(checked).toBeGreaterThan(500);
}

const uidGen = () => {
  let n = 0;
  return () => `2.25.${++n}`;
};

describe('axis codes follow nibabel (io_orientation)', () => {
  it(`random affines: every code is nibabel ${refs.nibabel}'s aff2axcodes`, () => {
    const wrong = refs.random.filter((c) => axisCodes(c.affine) !== c.codes);
    expect(wrong.map((c) => `${axisCodes(c.affine)} != ${c.codes}`)).toEqual([]);
    expect(refs.random.length).toBe(2000);
  });

  for (const c of refs.tilts) {
    it(`${c.degrees} degrees about ${c.axis} (${c.of}): ${c.codes}`, () => {
      expect(axisCodes(c.affine)).toBe(c.codes);
    });
  }
});

describe('very oblique files (header edit of the real chest CT)', async () => {
  const original = await readNifti(raw());

  for (const axis of [0, 1, 2] as const) {
    for (const degrees of [44, 46]) {
      it(`${degrees} degrees about ${'xyz'[axis]}: nibabel's codes, and every voxel where the header puts it`, async () => {
        const affine = mul(rotation(axis, degrees), original.affineRas);
        const ref = refs.tilts.find((t) => t.of === 'chest_ct' && t.axis === 'xyz'[axis] && t.degrees === degrees)!;
        const vol = await readNifti(withSform(affine));
        expect(vol.orientationUnknown).toBeUndefined();
        for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) expect(vol.affineRas[r]![c]!).toBeCloseTo(affine[r]![c]!, 3);
        expect(axisCodes(vol.affineRas)).toBe(ref.codes);
        const series = volumeToDicomSeries(vol, { name: 'oblique.nii', uid: uidGen() });
        expectPlacedBy(series, affine, original.dims, original.voxels);
      });
    }
  }
});

describe('a NIfTI file with no orientation in its header', async () => {
  const original = await readNifti(raw());

  it('the real chest CT says how it is oriented', () => {
    expect(original.orientationUnknown).toBeUndefined();
  });

  it("is read as nibabel reads it (Analyze: LAS, centred), and flagged", async () => {
    const vol = await readNifti(withoutOrientation());
    expect(vol.orientationUnknown).toBe(true);
    expect(refs.noOrientation.codes).toBe('LAS');
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) expect(vol.affineRas[r]![c]!).toBeCloseTo(refs.noOrientation.affine[r]![c]!, 4);
    expect(axisCodes(vol.affineRas)).toBe('LAS');
    // Same voxels as the original file.
    expect(vol.dims).toEqual(original.dims);
    expect(vol.voxels.length).toBe(original.voxels.length);
    let differ = 0;
    for (let i = 0; i < vol.voxels.length; i++) if (vol.voxels[i] !== original.voxels[i]) differ++;
    expect(differ).toBe(0);
  });

  it('converts with every voxel where nibabel puts it, and the warning written into the series', async () => {
    const vol = await readNifti(withoutOrientation());
    const series = volumeToDicomSeries(vol, { name: 'no-orientation.nii', uid: uidGen() });
    expectPlacedBy(series, refs.noOrientation.affine, original.dims, original.voxels);
    for (const inst of [series.instances[0]!, series.instances.at(-1)!]) {
      const ds = readBack(inst.bytes);
      expect(ds.ImageComments).toBe(ORIENTATION_UNKNOWN_WARNING);
      expect(inst.metadata.ImageComments).toBe(ORIENTATION_UNKNOWN_WARNING);
    }
    expect(ORIENTATION_UNKNOWN_WARNING).toBe(
      'This file has no orientation. It is shown the way FSL and nibabel read it; left/right or front/back may be wrong.'
    );
  });

  it('a negative sform or qform code is a transform to use (nibabel: any code but 0), not a missing one', async () => {
    const codes = (q: number, sf: number) => {
      const b = raw();
      const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
      v.setInt16(252, q, true);
      v.setInt16(254, sf, true);
      return b;
    };
    const sform = await readNifti(codes(0, 1));
    const sformNegative = await readNifti(codes(0, -1));
    expect(sformNegative.orientationUnknown).toBeUndefined();
    expect(sformNegative.affineRas).toEqual(sform.affineRas);
    const qform = await readNifti(codes(1, 0));
    const qformNegative = await readNifti(codes(-1, 0));
    expect(qformNegative.orientationUnknown).toBeUndefined();
    expect(qformNegative.affineRas).toEqual(qform.affineRas);
    // Neither is the no-orientation guess.
    const none = await readNifti(withoutOrientation());
    expect(qformNegative.affineRas).not.toEqual(none.affineRas);
    expect(sformNegative.affineRas).not.toEqual(none.affineRas);
  });

  it('a file that says its orientation gets no such note', async () => {
    const series = volumeToDicomSeries(original, { name: 'chest.nii', uid: uidGen() });
    expect(series.instances[0]!.metadata.ImageComments).toBeUndefined();
  });
});
