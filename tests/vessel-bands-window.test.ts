/**
 * The five bands of the label mapping test model (examples/label-mapping/
 * vessel_bands.onnx, scripts/build_vessel_bands_onnx.py) through the app's
 * sliding window on the real example CT (examples/CT_AVM.nii.gz), against the
 * voxel counts the build script prints and examples/README.md and
 * e2e/label-mapping.spec.ts use. The session is a stand-in that applies the
 * same bands as the graph; the ONNX file itself runs in the browser
 * (e2e/label-mapping.spec.ts).
 *
 * The scan (256 x 242 x 154) is larger than the 64-voxel patch on every axis,
 * so nothing is padded and the padding setting cannot change these counts
 * (docs/MODEL_LOADING.md, section 11). The manifest leaves padding at the
 * default.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { preparePreprocessing } from '../src/lib/inference/preprocess';
import { parseManifest } from '../src/lib/inference/manifest';
import { manifestWindowOptions, slidingWindowInference } from '../src/lib/inference/sliding-window';
import { readNifti } from '../src/lib/ohif/volume-readers';
import type { ort as Ort } from '../src/lib/inference/ort-runtime';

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
    // As the inference worker does: the manifest's window, with the default padding (the constant 0).
    const opts = manifestWindowOptions(manifest.inference);
    expect(opts.padding).toEqual({ mode: 'constant', value: 0 });
    const out = await slidingWindowInference(bandSession(), pre.data, pre.dims, opts);
    const counts: Record<number, number> = {};
    for (const v of out.mask) if (v) counts[v] = (counts[v] ?? 0) + 1;
    expect(counts).toEqual({ 1: 81236, 2: 65054, 3: 39576, 4: 10830, 5: 37768 });
  });
});
