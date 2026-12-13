/**
 * Sliding-window inference on a volume thinner than the model's patch on one
 * axis (a scan of 56 slices under a 64-voxel patch). The patch is padded with
 * zeros and only the voxels inside the volume are kept; before this the rows
 * past the edge were read and written out of place, which labelled the first
 * slices wrongly.
 *
 * The edge cases use small made-up arrays, because each voxel's expected
 * label has to be known by hand; the session there is a stand-in that labels
 * each voxel by its own value. The last case is real data: the bands of the
 * five-label test model (examples/label-mapping/vessel_bands.onnx) run on the
 * real example CT (examples/CT_AVM.nii.gz) against the counts its build
 * script prints. The ONNX file itself runs in the browser
 * (e2e/label-mapping.spec.ts).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { preparePreprocessing } from '../src/lib/inference/preprocess';
import { parseManifest } from '../src/lib/inference/manifest';
import { slidingWindowInference } from '../src/lib/inference/sliding-window';
import { readNifti } from '../src/lib/ohif/volume-readers';
import type { ort as Ort } from '../src/lib/inference/ort-runtime';

/** A model of `classes` outputs: one-hot of the rounded voxel value (0 = background). */
function perVoxelSession(classes: number, seen: Float32Array[] = []): Ort.InferenceSession {
  return {
    inputNames: ['voxels'],
    outputNames: ['seg'],
    run: async (feeds: Record<string, { data: Float32Array; dims: readonly number[] }>) => {
      const input = feeds.voxels!;
      seen.push(Float32Array.from(input.data));
      const n = input.data.length;
      const data = new Float32Array(classes * n);
      for (let i = 0; i < n; i++) data[Math.min(classes - 1, Math.max(0, Math.round(input.data[i]!))) * n + i] = 1;
      return { seg: { data, dims: [1, classes, input.dims[2]!, input.dims[3]!, input.dims[4]!] } };
    },
  } as unknown as Ort.InferenceSession;
}

function volumeOf(dims: [number, number, number], value: (x: number, y: number, z: number) => number): Float32Array {
  const [X, Y, Z] = dims;
  const v = new Float32Array(X * Y * Z);
  for (let z = 0; z < Z; z++) for (let y = 0; y < Y; y++) for (let x = 0; x < X; x++) v[z * X * Y + y * X + x] = value(x, y, z);
  return v;
}

describe('slidingWindowInference at the edges of a small volume', () => {
  it('a volume thinner than the patch gets each voxel its own label, first and last slices included', async () => {
    const dims: [number, number, number] = [12, 10, 5];
    // Label 2 in a block, 1 in one corner column, background elsewhere.
    const volume = volumeOf(dims, (x, y, z) => (x >= 4 && x < 8 && y >= 3 && y < 7 ? 2 : x === 0 && y === 0 ? 1 : z === 4 && x === 11 ? 3 : 0));
    const seen: Float32Array[] = [];
    const out = await slidingWindowInference(perVoxelSession(4, seen), volume, dims, { patch: [8, 8, 8], overlap: 0.25 });
    expect(out.dims).toEqual(dims);
    expect(Array.from(out.mask)).toEqual(Array.from(volume));
    // Past the volume the patch holds zeros, never rows from elsewhere.
    for (const patch of seen) {
      for (let pz = 5; pz < 8; pz++) expect(Array.from(patch.subarray(pz * 64, (pz + 1) * 64)).every((v) => v === 0)).toBe(true);
    }
  });

  it('a volume narrower than the patch on every axis is padded, not wrapped', async () => {
    const dims: [number, number, number] = [5, 6, 3];
    const volume = volumeOf(dims, (x, y, z) => (x + y + z) % 3);
    const out = await slidingWindowInference(perVoxelSession(3), volume, dims, { patch: [8, 8, 8], overlap: 0.5 });
    expect(Array.from(out.mask)).toEqual(Array.from(volume));
  });

  it('a volume larger than the patch is unchanged by the padding', async () => {
    const dims: [number, number, number] = [19, 17, 11];
    const volume = volumeOf(dims, (x, y, z) => (x * 7 + y * 3 + z) % 4);
    const out = await slidingWindowInference(perVoxelSession(4), volume, dims, { patch: [8, 8, 8], overlap: 0.25 });
    expect(Array.from(out.mask)).toEqual(Array.from(volume));
  });
});

/**
 * The bands of examples/label-mapping/vessel_bands.onnx (scripts/build_vessel_bands_onnx.py),
 * in the stored numbers of examples/CT_AVM.nii.gz (0..255, scaled by the file's slope).
 */
const BANDS: Array<[label: number, from: number, below: number]> = [
  [1, 20, 60],
  [2, 80, 140],
  [3, 140, 200],
  [4, 200, Infinity],
  [5, 60, 80],
];
const SLOPE = 2.2086275;

function bandSession(): Ort.InferenceSession {
  return {
    inputNames: ['voxels'],
    outputNames: ['seg'],
    run: async (feeds: Record<string, { data: Float32Array; dims: readonly number[] }>) => {
      const input = feeds.voxels!;
      const n = input.data.length;
      const data = new Float32Array(6 * n);
      for (let i = 0; i < n; i++) {
        const x = input.data[i]!;
        const band = BANDS.find(([, from, below]) => x > ((from - 0.5) * SLOPE) / 255 && x < ((below - 0.5) * SLOPE) / 255);
        data[(band ? band[0] : 0) * n + i] = 1;
      }
      return { seg: { data, dims: [1, 6, input.dims[2]!, input.dims[3]!, input.dims[4]!] } };
    },
  } as unknown as Ort.InferenceSession;
}

// Reads and runs the whole real scan (9.5 million voxels, 75 patches): a few seconds.
describe('the five bands of the label mapping test model on the real example CT', { timeout: 120_000 }, () => {
  it('give the voxel counts the build script prints, on the scan’s own grid', async () => {
    const manifest = parseManifest(JSON.parse(readFileSync('examples/label-mapping/vessel_bands.json', 'utf8')));
    const vol = await readNifti(new Uint8Array(readFileSync('examples/CT_AVM.nii.gz')));
    expect(vol.dims).toEqual([256, 242, 154]);
    const spacing: [number, number, number] = [Math.abs(vol.affineRas[0]![0]!), Math.abs(vol.affineRas[1]![1]!), Math.abs(vol.affineRas[2]![2]!)];
    const pre = preparePreprocessing(vol.voxels as Float32Array, vol.dims, spacing, manifest);
    // The manifest's spacing is the scan's, to the rounding of the grid: nothing is resampled.
    expect(pre.dims).toEqual(vol.dims);
    if (manifest.inference.type !== 'sliding_window') throw new Error('expected a sliding-window model');
    const out = await slidingWindowInference(bandSession(), pre.data, pre.dims, { patch: manifest.inference.patch, overlap: manifest.inference.overlap });
    const counts: Record<number, number> = {};
    for (const v of out.mask) if (v) counts[v] = (counts[v] ?? 0) + 1;
    expect(counts).toEqual({ 1: 81236, 2: 65054, 3: 39576, 4: 10830, 5: 37768 });
  });
});
