import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readNifti, type ScalarVolume } from '../src/lib/ohif/volume-readers';
import { volumeToDicomSeries } from '../src/lib/ohif/nifti-to-dicom';
import { cross, dot, geometryFromImagePlanes, type ImagePlane, type Vec3, type VolumeGeometry } from '../src/lib/ohif/geometry';
import { resampleLabelsToGeometry } from '../src/lib/ohif/bridge-core';
import { modelInput, type ModelOrientation } from '../src/lib/inference/orientation';
import { maskForExport } from '../src/lib/export/mask-grid';
import { writeNifti1Uint8 } from '../src/lib/export/nifti';

/**
 * The app path for a local NIfTI, without the browser: the file is
 * converted to a DICOM series (what OHIF displays), the model runs on
 * `modelInput(file, orientation)`, its output is mapped onto the display
 * grid (what OHIF stores), and the export maps it back. The exported mask
 * must equal the model applied to the file array, voxel for voxel, with the
 * file's shape and affine.
 */

// examples/threshold_seg.onnx: minmax 0..255 normalisation, label 1 where > 0.5.
const threshold = (v: ArrayLike<number>) => Uint8Array.from(v as ArrayLike<number>, (x) => (x / 255 > 0.5 ? 1 : 0));

let ctAvm: Promise<ScalarVolume> | null = null;
const loadCtAvm = () => (ctAvm ??= readNifti(new Uint8Array(readFileSync('examples/CT_AVM.nii.gz'))));

let converted: ImagePlane[] | null = null;

function displayGeometry(vol: ScalarVolume, order: 'ascending' | 'descending'): VolumeGeometry {
  let n = 0;
  converted ??= volumeToDicomSeries(vol, { name: 'CT_AVM.nii.gz', uid: () => `2.25.${++n}`, date: '20260101' }).instances.map(({ metadata: m }) => {
    const iop = m.ImageOrientationPatient as number[];
    const ps = m.PixelSpacing as number[];
    return {
      imagePositionPatient: m.ImagePositionPatient as Vec3,
      rowCosines: iop.slice(0, 3) as Vec3,
      columnCosines: iop.slice(3, 6) as Vec3,
      rowPixelSpacing: ps[0]!,
      columnPixelSpacing: ps[1]!,
      rows: m.Rows as number,
      columns: m.Columns as number,
    };
  });
  const planes = [...converted];
  // OHIF sorts slices by position along the normal; cover both directions.
  const normal = cross(planes[0]!.rowCosines, planes[0]!.columnCosines);
  planes.sort((a, b) => dot(a.imagePositionPatient, normal) - dot(b.imagePositionPatient, normal));
  if (order === 'descending') planes.reverse();
  return geometryFromImagePlanes(planes);
}

// The first case reads, converts and resamples the whole CT_AVM volume (~4 s locally, ~7 s on
// CI runners), so the default 5 s per-test limit is too tight for real data.
describe('mask export on the source grid', { timeout: 60_000 }, () => {
  for (const orientation of ['native', 'RAS', 'LPS'] as ModelOrientation[]) {
    for (const order of ['ascending', 'descending'] as const) {
      it(`CT_AVM, ${orientation} model, slices ${order}: export equals the model on the file array`, async () => {
        const vol = await loadCtAvm();
        const display = displayGeometry(vol, order);
        const input = modelInput(vol, orientation);
        const onDisplay = resampleLabelsToGeometry({ labels: threshold(input.voxels), dims: input.dims, affineRas: input.affineRas }, display);

        const out = maskForExport({ labels: onDisplay, ...display }, vol);
        expect(out.dims).toEqual(vol.dims);
        expect(out.affineRas).toEqual(vol.affineRas);
        const reference = threshold(vol.voxels);
        let mismatches = 0;
        for (let i = 0; i < reference.length; i++) if (out.labels[i] !== reference[i]) mismatches++;
        expect(mismatches).toBe(0);
        expect(reference.reduce((s, v) => s + v, 0)).toBeGreaterThan(1000);
      });
    }
  }

  it('the written file reads back with the source shape, affine and voxels', async () => {
    const vol = await loadCtAvm();
    const display = displayGeometry(vol, 'ascending');
    const onDisplay = resampleLabelsToGeometry({ labels: threshold(vol.voxels), dims: vol.dims, affineRas: vol.affineRas }, display);
    const out = maskForExport({ labels: onDisplay, ...display }, vol);
    const [srowX, srowY, srowZ] = out.affineRas as [number[], number[], number[]];
    const bytes = writeNifti1Uint8({
      mask: out.labels as Uint8Array,
      dims: out.dims,
      spacing: [1, 1, 1],
      srowX: srowX as [number, number, number, number],
      srowY: srowY as [number, number, number, number],
      srowZ: srowZ as [number, number, number, number],
    });
    const back = await readNifti(bytes);
    expect(back.dims).toEqual(vol.dims);
    expect(back.affineRas).toEqual(vol.affineRas);
    const reference = threshold(vol.voxels);
    let mismatches = 0;
    for (let i = 0; i < reference.length; i++) if (back.voxels[i] !== reference[i]) mismatches++;
    expect(mismatches).toBe(0);
  });

  it('a series with no source file (DICOM, IDC) exports on the display grid', () => {
    const display: VolumeGeometry = { dims: [2, 2, 2], spacing: [1, 1, 2], origin: [10, 20, 30], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
    const labels = Uint8Array.from([0, 1, 0, 1, 1, 0, 1, 0]);
    const out = maskForExport({ labels, ...display }, null);
    expect(out.labels).toBe(labels);
    expect(out.dims).toEqual([2, 2, 2]);
    // LPS → RAS: x and y negated.
    expect(out.affineRas).toEqual([
      [-1, 0, 0, -10],
      [0, -1, 0, -20],
      [0, 0, 2, 30],
      [0, 0, 0, 1],
    ]);
  });
});
