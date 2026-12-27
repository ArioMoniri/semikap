/**
 * The real SOLO, Decoupled SOLO and SOLOv2 models (mmdetection 3.3.0, COCO,
 * ResNet-50 FPN, Apache-2.0) in the app's ONNX Runtime (onnxruntime-web,
 * WASM), exported with scripts/build_solo_reference.py --onnx, on the real H&E
 * example: TAMIAS's own preprocessing (fit to 192 × 96), the model, TAMIAS's
 * decoder, against what mmdetection's post-processing made of the same image
 * (tests/fixtures/solo/solo-reference.json). Only with E2E_SOLO set to the
 * folder of the three ONNX files; the models are never committed.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeSolo, type SoloDecoder } from '../src/lib/instances/solo';
import { imageToInput, inputTransform } from '../src/lib/boxes/preprocess';
import { decodeRasterImage } from '../src/lib/pathology/tilesources/raster';

const DIR = process.env.E2E_SOLO;

/** IoU of a decoded mask and a reference one (column-major run lengths, LEB128, base64, of the mask cropped to its box). */
function maskIou(g: { x0: number; y0: number; x1: number; y1: number; mask: Uint8Array }, r: { bbox: [number, number, number, number]; rle: string }, width: number): number {
  const bytes = Buffer.from(r.rle, 'base64');
  const runs: number[] = [];
  for (let i = 0, v = 0, shift = 0; i < bytes.length; i++) {
    v |= (bytes[i]! & 0x7f) << shift;
    if (bytes[i]! & 0x80) shift += 7;
    else {
      runs.push(v);
      v = 0;
      shift = 0;
    }
  }
  const [x0, y0, , y1] = r.bbox;
  const h = y1 - y0;
  const ref = new Set<number>();
  let p = 0;
  runs.forEach((len, k) => {
    if (k % 2 === 1) for (let q = p; q < p + len; q++) ref.add((y0 + (q % h)) * width + x0 + Math.floor(q / h));
    p += len;
  });
  let inter = 0;
  let area = 0;
  const mw = g.x1 - g.x0;
  for (let y = 0; y < g.y1 - g.y0; y++) for (let x = 0; x < mw; x++) {
    if (!g.mask[y * mw + x]) continue;
    area++;
    if (ref.has((y + g.y0) * width + x + g.x0)) inter++;
  }
  return inter / (area + ref.size - inter);
}

describe.skipIf(!DIR)('SOLO-family models in ONNX Runtime on the H&E example', () => {
  it('give mmdetection\'s instances', async () => {
    const ref = JSON.parse(readFileSync('tests/fixtures/solo/solo-reference.json', 'utf8'));
    const image = await decodeRasterImage(new Uint8Array(readFileSync('examples/pathology/colon_he_cptac_coad.jpg')), 'jpeg', 'example');
    const [iw, ih] = ref.input.size as [number, number];
    const t = inputTransform({ width: image.width, height: image.height }, { width: iw, height: ih }, 'fit');
    const n = image.width * image.height;
    const rgb = [0, 1, 2].map((c) => Float32Array.from({ length: n }, (_, i) => image.rgba[i * 4 + c]! / 255)) as [Float32Array, Float32Array, Float32Array];
    const input = imageToInput({ rgb, width: image.width, height: image.height }, t);
    // The input as mmdet made it (from PIL's decode of the same JPEG).
    let worst = 0;
    for (const [c, y, x, v] of ref.input.samples as [number, number, number, number][]) worst = Math.max(worst, Math.abs(input[c * iw * ih + y * iw + x]! - v));
    expect(worst).toBeLessThan(0.05);

    const { ort } = await import('../src/lib/inference/ort-runtime');
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary = new Uint8Array(readFileSync('node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm'));
    for (const decoder of ['solo', 'decoupled-solo', 'solov2'] as SoloDecoder[]) {
      const session = await ort.InferenceSession.create(new Uint8Array(readFileSync(`${DIR}/${decoder}_r50_fpn_coco.onnx`)), { executionProviders: ['wasm'] });
      const out = await session.run({ input: new ort.Tensor('float32', input, [1, 3, ih, iw]) });
      const tensors = Object.fromEntries(Object.entries(out).map(([k, v]) => [k, { data: v.data as Float32Array, dims: v.dims }]));
      const cfg = ref.testCfg;
      const got = decodeSolo(
        tensors,
        {
          decoder,
          export: 'raw-heads',
          scoreThreshold: cfg.score_thr,
          maskThreshold: cfg.mask_thr,
          maxInstances: cfg.max_per_img,
          nms: { type: 'matrix', kernel: 'gaussian', sigma: cfg.sigma, preTopK: cfg.nms_pre, filterThreshold: cfg.filter_thr },
          grids: ref.grids,
          strides: ref.strides,
        },
        t
      );
      const want = ref.variants[decoder].instances as { label: number; score: number; bbox: [number, number, number, number]; rle: string; area: number }[];
      // Another runtime and another JPEG decoder: the clear instances are the same; those scoring near the
      // threshold (0.03 here, with scores below 0.1 on a slide a COCO model does not know) may differ.
      const top = Math.min(5, want.filter((w) => w.score >= 0.03).length);
      expect(top, decoder).toBeGreaterThanOrEqual(3);
      // Order can swap between two near-equal scores: each clear reference instance has its match, same class, mask
      // IoU > 0.8. The exported graph itself differs from PyTorch by up to 0.006 in mask probability (the ONNX
      // check in scripts/build_solo_reference.py), which moves edges at the 0.5 threshold; the decoder alone
      // matches mmdetection to IoU 0.99 on the same tensors (tests/solo.test.ts).
      for (let i = 0; i < top; i++) {
        const w = want[i]!;
        const best = got
          .filter((g) => g.label === w.label)
          .map((g) => ({ g, iou: maskIou(g, w, image.width) }))
          .sort((a, b) => b.iou - a.iou)[0];
        console.log(`${decoder} instance ${i}: class ${w.label}, score ${best?.g.score.toFixed(4)} vs ${w.score.toFixed(4)}, mask IoU ${best?.iou.toFixed(3)}`);
        expect(best?.iou ?? 0, `${decoder} ${i} mask`).toBeGreaterThan(0.8);
        expect(Math.abs(best!.g.score - w.score), `${decoder} ${i} score`).toBeLessThan(0.005);
      }
      await session.release();
    }
  }, 300_000);
});
