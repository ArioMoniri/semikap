/**
 * The viewer draws a float image's NaN voxels ("no value", #218) as the background, not white
 * (#233). The image: examples/real/chest_ct.nii.gz, a real chest CT from the public archive IDC
 * (CC BY 4.0, 256 × 196 × 41), as float32 with every voxel outside the body set to NaN (the
 * body mask is the CT's own, e2e/fixtures/nan-background.ts; nothing is drawn).
 *
 * Expected, worked out here from the image alone: in the DICOM series the viewer shows, each NaN
 * voxel stores the same integer as the image's lowest finite value (air), below the window, and
 * every finite voxel stores exactly what it stored before (the same rescale, the same rounding).
 * The volume kept for models still has its NaN.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as dcmjsNs from 'dcmjs';
import { chooseStorage, displayVolume, volumeToDicomSeries } from '../src/lib/ohif/nifti-to-dicom';
import { readNifti, type ScalarVolume } from '../src/lib/ohif/volume-readers';
import { convertVolumeFile } from '../src/lib/ohif/volume-convert';
import { outsideBody } from '../e2e/fixtures/nan-background';
import { gzipSync, gunzipSync } from 'node:zlib';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const dcmjs = dcmjsNs as any;

const CHEST = 'examples/real/chest_ct.nii.gz';
const chest = await readNifti(new Uint8Array(readFileSync(CHEST)));
const hu = Float32Array.from(chest.voxels as ArrayLike<number>);
const outside = outsideBody(hu, chest.dims);
const noValue = outside.reduce((s, x) => s + x, 0);
const withNaN = hu.map((x, i) => (outside[i] ? NaN : x));
const lowest = withNaN.reduce((m, x) => (x < m ? x : m), Infinity);

function pixelsOf(bytes: Uint8Array, signed: boolean): Int16Array | Uint16Array {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const ds = dcmjs.data.DicomMetaDictionary.naturalizeDataset(dcmjs.data.DicomMessage.readFile(ab).dict);
  return signed ? new Int16Array(ds.PixelData[0]) : new Uint16Array(ds.PixelData[0]);
}

let n = 0;
const uid = () => `2.25.${++n}`;

describe('NaN voxels in the viewer (#233), on the real chest CT with NaN outside the body', () => {
  const source: ScalarVolume = { voxels: withNaN, dims: chest.dims, affineRas: chest.affineRas };
  const series = volumeToDicomSeries(source, { name: 'chest_nan.nii.gz', modality: 'CT', uid });
  const shown = displayVolume(source);
  const shownOutside = displayVolume({ voxels: outside, dims: chest.dims, affineRas: chest.affineRas }).voxels;
  // The storage is chosen from the image as before: NaN plays no part in it.
  const storage = chooseStorage(withNaN);
  const lowestCode = Math.round((lowest - storage.intercept) / storage.slope);

  it('has NaN outside the body, and air as its lowest value', () => {
    expect(noValue).toBeGreaterThan(0.1 * hu.length);
    expect(lowest).toBeLessThan(-900);
  });

  it('stores each NaN voxel as the lowest value, below the window, and every finite voxel as before', () => {
    const [nx, ny, nz] = shown.dims;
    const slice = nx * ny;
    let nanSeen = 0;
    let finiteChanged = 0;
    let nanWrong = 0;
    for (let k = 0; k < nz; k++) {
      const inst = series.instances[k]!;
      const md = inst.metadata as { RescaleSlope: number; RescaleIntercept: number; WindowCenter: number; WindowWidth: number; PixelRepresentation: number };
      expect([md.RescaleSlope, md.RescaleIntercept]).toEqual([storage.slope, storage.intercept]);
      expect([md.WindowCenter, md.WindowWidth]).toEqual([40, 400]);
      const px = pixelsOf(inst.bytes, md.PixelRepresentation === 1);
      for (let i = 0; i < slice; i++) {
        const v = shown.voxels[k * slice + i]!;
        if (shownOutside[k * slice + i]) {
          if (v !== v) nanSeen++;
          if (px[i] !== lowestCode) nanWrong++;
        } else if (px[i] !== Math.round((v - storage.intercept) / storage.slope)) finiteChanged++;
      }
    }
    expect(nanSeen).toBe(noValue);
    expect(nanWrong).toBe(0);
    expect(finiteChanged).toBe(0);
    // In modality units the background is air, under the window's lower edge (40 - 400 / 2).
    expect(Math.abs(lowestCode * storage.slope + storage.intercept - lowest)).toBeLessThanOrEqual(storage.slope / 2);
    expect(lowestCode * storage.slope + storage.intercept).toBeLessThan(40 - 200);
  });

  it('keeps NaN in the volume models receive (the file conversion the worker runs)', async () => {
    const raw = gunzipSync(readFileSync(CHEST));
    const head = Buffer.from(raw.subarray(0, 352));
    const h = new DataView(head.buffer, head.byteOffset, 352);
    h.setInt16(70, 16, true);
    h.setInt16(72, 32, true);
    h.setFloat32(112, 1, true);
    h.setFloat32(116, 0, true);
    const file = gzipSync(Buffer.concat([head, Buffer.from(withNaN.buffer)]));
    const result = await convertVolumeFile('chest_nan.nii.gz', new Uint8Array(file), {});
    const kept = result.volume.voxels;
    let nan = 0;
    for (let i = 0; i < kept.length; i++) if (kept[i] !== kept[i]) nan++;
    expect(nan).toBe(noValue);
  });
});
