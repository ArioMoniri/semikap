/**
 * A catalogue case read from its DICOM files (#192, S9): the CT series as a
 * volume (src/lib/catalogue/dicom-series.ts) and its DICOM-SEG placed on it
 * by geometry, segments mapped by name to the catalogue's reference labels,
 * 1 liver and 2 tumour, vessels left out (src/lib/catalogue/case-loader.ts).
 *
 * The CTs are the repo's real examples (examples/real/chest_ct.nii.gz stored
 * LPS, examples/CT_AVM.nii.gz stored RAS), written as DICOM series by the
 * app's own converter; the SEG is written with dcmjs from regions of the
 * real CT (tests/fixtures/dicom-seg-file.ts).
 */
import { readFileSync } from 'node:fs';
import * as dcmjsNs from 'dcmjs';
import { describe, expect, it } from 'vitest';
import { readNifti } from '../src/lib/ohif/volume-readers';
import { chooseStorage, displayVolume, volumeToDicomSeries } from '../src/lib/ohif/nifti-to-dicom';
import { affineRasToLps } from '../src/lib/ohif/geometry';
import { readDicomCtSeries } from '../src/lib/catalogue/dicom-series';
import { caseFromFiles, classifySegment } from '../src/lib/catalogue/case-loader';
import { segFile } from './fixtures/dicom-seg-file';
import { asBytes } from '../src/types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const dcmjs = dcmjsNs as any;
let n = 0;
const uid = () => `2.25.${++n}`;

async function series(path: string) {
  const vol = await readNifti(new Uint8Array(readFileSync(path)));
  const conv = volumeToDicomSeries(vol, { name: 'example', modality: 'CT', uid });
  return { vol, display: displayVolume(vol), files: conv.instances.map((i, k) => ({ name: `f${k}.dcm`, bytes: asBytes(i.bytes) })) };
}

/** Index of the first value that differs, or -1. */
function firstDiff(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) return 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return i;
  return -1;
}

/** The same file with header values changed. */
function withTags(bytes: Uint8Array, tags: Record<string, unknown>): Uint8Array {
  const d = dcmjs.data.DicomMessage.readFile(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const nat = dcmjs.data.DicomMetaDictionary.naturalizeDataset(d.dict);
  d.dict = dcmjs.data.DicomMetaDictionary.denaturalizeDataset({ ...nat, ...tags });
  return new Uint8Array(d.write());
}

describe('readDicomCtSeries', () => {
  it.each(['examples/real/chest_ct.nii.gz', 'examples/CT_AVM.nii.gz'])('%s: the series reads back as the volume it was written from, in any file order', async (path) => {
    const { display, files } = await series(path);
    const shuffled = [...files].reverse();
    shuffled.push(shuffled.splice(3, 1)[0]!);
    const got = readDicomCtSeries(shuffled);
    expect(got.dims).toEqual(display.dims);
    // Integer CT is stored exactly; a float volume to the converter's 16-bit step.
    const { slope } = chooseStorage(display.voxels);
    if (slope === 1) expect(firstDiff(got.voxels, display.voxels)).toBe(-1);
    else {
      let worst = 0;
      for (let i = 0; i < got.voxels.length; i++) worst = Math.max(worst, Math.abs(got.voxels[i]! - display.voxels[i]!));
      expect(worst).toBeLessThanOrEqual(slope / 2 + 1e-3);
    }
    got.affineRas.forEach((row, r) => row.forEach((v, c) => expect(v).toBeCloseTo(display.affineRas[r]![c]!, 4)));
    // The grid a DICOM-SEG is placed on is the same, in LPS.
    const lps = affineRasToLps(got.affineRas);
    expect(got.geometry.origin[0]).toBeCloseTo(lps[0]![3]!, 4);
    expect(got.geometry.dims).toEqual(got.dims);
  });

  it('keeps one acquisition of a multi-phase series', async () => {
    const { display, files } = await series('examples/real/chest_ct.nii.gz');
    // A second phase at the same positions, other values: acquisition 2.
    const phase2 = files.map((f) => ({ name: `p2-${f.name}`, bytes: asBytes(withTags(f.bytes, { AcquisitionNumber: 2, RescaleIntercept: 7, SOPInstanceUID: uid() })) }));
    const phase1 = files.map((f) => ({ ...f, bytes: asBytes(withTags(f.bytes, { AcquisitionNumber: 1 })) }));
    const one = readDicomCtSeries([...phase2, ...phase1], { acquisition: 1 });
    expect(firstDiff(one.voxels, display.voxels)).toBe(-1);
    const two = readDicomCtSeries([...phase2, ...phase1], { acquisition: 2 });
    expect(two.voxels[0]).toBe(display.voxels[0]! + 7);
    expect(() => readDicomCtSeries([...phase2, ...phase1])).toThrow(/two slices at one position/);
    expect(() => readDicomCtSeries(phase1, { acquisition: 3 })).toThrow(/acquisition 3/);
  });

  it('refuses a series with a missing slice', async () => {
    const { files } = await series('examples/real/chest_ct.nii.gz');
    expect(() => readDicomCtSeries([...files.slice(0, 10), ...files.slice(11)])).toThrow(/not evenly spaced/);
  });
});

describe('classifySegment', () => {
  it.each([
    ['Liver', 1],
    ['Liver Remnant', 1],
    ['Mass', 2],
    ['Tumor_3', 2],
    ['liver tumour', 2],
    ['Portal vein', 0],
    ['Hepatic', 0],
    ['Aorta', 0],
    ['portal vein tumour thrombus', 2],
    ['Spleen', 0],
  ])('%s → %d', (name, want) => expect(classifySegment(name)).toBe(want));
});

describe('caseFromFiles', () => {
  it('places the SEG on the CT and maps its segments to 1 liver, 2 tumour, vessels left out', async () => {
    const { display, files } = await series('examples/real/chest_ct.nii.gz');
    const ct = readDicomCtSeries(files);
    const [nx, ny, nz] = ct.dims;
    const lps = affineRasToLps(ct.affineRas);
    const at = (k: number) => [0, 1, 2].map((r) => lps[r]![2]! * k + lps[r]![3]!);
    const orient = [lps[0]![0]! / ct.geometry.spacing[0], lps[1]![0]! / ct.geometry.spacing[0], lps[2]![0]! / ct.geometry.spacing[0], lps[0]![1]! / ct.geometry.spacing[1], lps[1]![1]! / ct.geometry.spacing[1], lps[2]![1]! / ct.geometry.spacing[1]];
    // Regions of the real CT: "Liver" = soft tissue 0..100 HU, "Mass" = 40..60 HU inside it, "Portal vein" = >150 HU.
    const plane = nx * ny;
    const region = (k: number, test: (v: number) => boolean) => Array.from({ length: plane }, (_, p) => (test(display.voxels[k * plane + p]!) ? 1 : 0));
    const ks = [10, 20, 30];
    const frames = ks.flatMap((k) => [
      { segment: 1, position: at(k), pixels: region(k, (v) => v >= 0 && v <= 100) },
      { segment: 2, position: at(k), pixels: region(k, (v) => v >= 40 && v <= 60) },
      { segment: 3, position: at(k), pixels: region(k, (v) => v > 150) },
    ]);
    const seg = segFile({
      type: 'BINARY',
      rows: ny,
      columns: nx,
      pixelSpacing: [ct.geometry.spacing[1], ct.geometry.spacing[0]],
      sharedOrientation: orient,
      segments: [
        { number: 1, label: 'Liver' },
        { number: 2, label: 'Mass' },
        { number: 3, label: 'Portal vein' },
      ],
      frames,
    });
    const c = caseFromFiles(files, seg);
    expect(c.image.dims).toEqual([nx, ny, nz]);
    let checked = 0;
    for (let k = 0; k < nz; k++) {
      for (let p = 0; p < plane; p++) {
        const v = display.voxels[k * plane + p]!;
        const want = !ks.includes(k) ? 0 : v >= 40 && v <= 60 ? 2 : v >= 0 && v <= 100 ? 1 : 0;
        if (c.reference[k * plane + p] !== want) throw new Error(`voxel ${k}/${p}: ${c.reference[k * plane + p]} ≠ ${want}`);
        checked++;
      }
    }
    expect(checked).toBe(nx * ny * nz);
    expect(c.labels).toEqual({ 1: 'liver', 2: 'liver tumour' });
  });
});
