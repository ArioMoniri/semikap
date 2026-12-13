/**
 * Label volumes measured on a real CT, for the label statistics spec
 * (e2e/label-insights.spec.ts). Nothing here is made up: the image is
 * examples/real/chest_ct.nii.gz (Lung-PET-CT-Dx via IDC, CC BY 4.0; see
 * examples/real/README.md), its values are Hounsfield units, and each "case"
 * is one slab of axial slices of it. The reference mask of a slab marks each
 * voxel by the tissue band its HU value falls in; two "models" mark it with
 * the same bands moved by a fixed number of HU, so their volumes and overlaps
 * are real measurements of the same image that differ from the reference.
 */
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface Band {
  value: number;
  name: string;
  low: number;
  high: number;
}

/** Tissue bands in HU, low inclusive, high exclusive. */
export const BANDS: Band[] = [
  { value: 1, name: 'Lung', low: -950, high: -500 },
  { value: 2, name: 'Fat', low: -190, high: -30 },
  { value: 3, name: 'Soft tissue', low: 20, high: 80 },
  { value: 4, name: 'Enhanced blood', low: 150, high: 300 },
  { value: 5, name: 'Bone', low: 400, high: 1200 },
  { value: 6, name: 'Dense', low: 1200, high: 4000 },
];

/**
 * Thirteen bands of 100 HU from 300 to 1600, for more than 12 labels: bone
 * and contrast, so the densest bands are in only some slabs.
 */
export const NARROW_BANDS: Band[] = Array.from({ length: 13 }, (_, i) => ({
  value: i + 1,
  name: `${300 + i * 100}–${400 + i * 100} HU`,
  low: 300 + i * 100,
  high: 400 + i * 100,
}));

export interface Ct {
  dims: [number, number, number];
  /** Voxel volume in mL. */
  voxelMl: number;
  /** Voxel size in mm (x, y, z). */
  spacing: [number, number, number];
  hu: Int16Array;
}

export function readChestCt(): Ct {
  const raw = gunzipSync(readFileSync(resolve('examples', 'real', 'chest_ct.nii.gz')));
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  if (dv.getInt32(0, true) !== 348)
    throw new Error('chest_ct.nii.gz: not a little-endian NIfTI-1 file');
  const dims = [1, 2, 3].map((i) => dv.getInt16(40 + 2 * i, true)) as [number, number, number];
  if (dv.getInt16(70, true) !== 4) throw new Error('chest_ct.nii.gz: expected int16 voxels');
  const pix = [1, 2, 3].map((i) => dv.getFloat32(76 + 4 * i, true));
  const offset = dv.getFloat32(108, true);
  const slope = dv.getFloat32(112, true) || 1;
  const inter = dv.getFloat32(116, true);
  const n = dims[0] * dims[1] * dims[2];
  const hu = new Int16Array(n);
  for (let i = 0; i < n; i++) hu[i] = dv.getInt16(offset + 2 * i, true) * slope + inter;
  return { dims, voxelMl: (pix[0]! * pix[1]! * pix[2]!) / 1000, spacing: [pix[0]!, pix[1]!, pix[2]!], hu };
}

export interface LabelCounts {
  label: number;
  refVoxels: number;
  predVoxels: number;
  tp: number;
}

/**
 * Per slab of `slices` axial slices: per band, the voxels in the reference
 * band and in the band moved by `shift` HU, and their overlap.
 */
export function slabCounts(ct: Ct, bands: Band[], slices: number, shift: number): LabelCounts[][] {
  const [nx, ny, nz] = ct.dims;
  const plane = nx * ny;
  const out: LabelCounts[][] = [];
  for (let z0 = 0; z0 + slices <= nz; z0 += slices) {
    const counts = bands.map((b) => ({ label: b.value, refVoxels: 0, predVoxels: 0, tp: 0 }));
    for (let i = z0 * plane; i < (z0 + slices) * plane; i++) {
      const v = ct.hu[i]!;
      bands.forEach((b, k) => {
        const inRef = v >= b.low && v < b.high;
        const inPred = v >= b.low + shift && v < b.high + shift;
        if (inRef) counts[k]!.refVoxels++;
        if (inPred) counts[k]!.predVoxels++;
        if (inRef && inPred) counts[k]!.tp++;
      });
    }
    out.push(counts);
  }
  return out;
}
