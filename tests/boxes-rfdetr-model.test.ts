/**
 * The radiology box run of the inference worker (runBoxes) with a real
 * RF-DETR model in the app's ONNX Runtime (onnxruntime-web, WASM): slice 20
 * of the real chest CT, windowed, resized and run, the outputs decoded,
 * against what rfdetr's own code made of the same slice
 * (tests/fixtures/rfdetr/rfdetr-reference.json). Only with E2E_RFDETR set to
 * the path of an RF-DETR Nano ONNX export (scripts/build_rfdetr_reference.py
 * says how to make one); the model is never committed.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { InferenceApi } from '../src/workers/inference.worker';

const MODEL = process.env.E2E_RFDETR;

const exposed: { api: InferenceApi | null } = { api: null };
vi.mock('comlink', () => ({
  expose: (api: InferenceApi) => void (exposed.api = api),
  proxy: <T>(x: T) => x,
}));
// The worker's session: the real ONNX runtime, with its binary handed over (Node cannot fetch it).
vi.mock('../src/lib/inference/ort', () => ({
  createSession: async (bytes: Uint8Array) => {
    const { ort } = await import('../src/lib/inference/ort-runtime');
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary = new Uint8Array(readFileSync('node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm'));
    return { session: await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] }), provider: 'wasm', attempted: ['wasm'] };
  },
}));

describe.skipIf(!MODEL)('RF-DETR Nano in the inference worker on the chest CT', () => {
  it('gives the boxes rfdetr gives, within 0.5 px and 1e-4 in score', async () => {
    await import('../src/workers/inference.worker');
    const { parseManifest } = await import('../src/lib/inference/manifest');
    const { readNifti } = await import('../src/lib/ohif/volume-readers');
    const ref = JSON.parse(readFileSync('tests/fixtures/rfdetr/rfdetr-reference.json', 'utf8')) as {
      images: { ct: { sigmoid: { boxes: { label: number; score: number; xyxy: number[] }[] }[] } };
    };
    const vol = await readNifti(new Uint8Array(readFileSync('examples/real/chest_ct.nii.gz')));
    const manifest = parseManifest({
      name: 'RF-DETR Nano',
      version: '1.14.1',
      license: 'Apache-2.0',
      modality: 'CT',
      normalization: { type: 'window', level: 40, width: 400 },
      inference: { type: 'slice', inputSize: [384, 384], resize: 'stretch' },
      output: {
        type: 'detection',
        decoder: 'rf-detr',
        boxFormat: 'cxcywh-normalized',
        labels: Object.fromEntries(Array.from({ length: 91 }, (_, i) => [i, `class ${i}`])),
        scoreThreshold: 0.05,
        topK: 300,
      },
    });
    const res = await exposed.api!.runBoxes(
      {
        voxels: vol.voxels as Int16Array,
        dims: vol.dims as [number, number, number],
        modelBytes: new Uint8Array(readFileSync(MODEL!)),
        manifest,
        model: { name: 'RF-DETR Nano', version: '1.14.1', sha256: '' },
        slices: [20],
      },
      () => {}
    );
    const found = res.findings;
    const want = ref.images.ct.sigmoid[0]!.boxes;
    console.log(`RF-DETR Nano, one 384 × 384 image on WASM: ${res.timings.inferMs.toFixed(0)} ms`);
    // A box whose score sits at the threshold can fall either side of it in another runtime.
    expect(Math.abs(found.length - want.length)).toBeLessThanOrEqual(1);
    const n = Math.min(found.length, want.length, 20);
    for (let i = 0; i < n; i++) {
      expect(found[i]!.labelIndex).toBe(want[i]!.label);
      expect(Math.abs(found[i]!.score - want[i]!.score)).toBeLessThan(1e-4);
      const s = found[i]!.shape;
      [s.x0, s.y0, s.x1, s.y1].forEach((v, j) => expect(Math.abs(v - want[i]!.xyxy[j]!)).toBeLessThan(0.5));
    }
  }, 180_000);
});
