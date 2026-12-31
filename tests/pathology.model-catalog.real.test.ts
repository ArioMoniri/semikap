/**
 * Real models of the pathology catalogue through TAMIAS's own tiling,
 * preprocessing and output handling, in the app's ONNX Runtime
 * (onnxruntime-web, WASM), against each publisher's Python pipeline
 * (tests/fixtures/pathology-models/references.json, made by
 * scripts/build_pathology_model_refs.py). Issue #372.
 *
 * Opt-in: E2E_PATHO_MODELS is a folder with
 *   cx-tissue-seg.onnx            (huggingface.co, the catalogue's pinned file)
 *   tia-resnet18-kather100k.onnx  (scripts/export_pathology_onnx.py)
 * and E2E_KATHER the CRC-VAL-HE-7K sample of scripts/fetch_kather_sample.py.
 * Models and patches are never committed.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { catalogueEntry, type DownloadEntry } from '../src/lib/pathology/model-catalog';
import { parsePathologyManifest } from '../src/lib/pathology/manifest';
import { preprocessPatch, runTileInference, softmaxArgmax } from '../src/lib/pathology/tile-inference';
import { decodeRasterImage } from '../src/lib/pathology/tilesources/raster';

const MODELS = process.env.E2E_PATHO_MODELS;
const KATHER = process.env.E2E_KATHER;
const ref = JSON.parse(readFileSync('tests/fixtures/pathology-models/references.json', 'utf8'));
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

async function ortWasm() {
  const { ort } = await import('../src/lib/inference/ort-runtime');
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = new Uint8Array(readFileSync('node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm'));
  return ort;
}

/** Box-filter resampling of an RGBA image region, the way PIL's BOX filter does it. */
function boxRegion(img: { width: number; height: number; rgba: Uint8ClampedArray }, x0: number, y0: number, w: number, h: number, tw: number, th: number) {
  const out = new Uint8ClampedArray(tw * th * 4);
  const sx = w / tw;
  const sy = h / th;
  for (let ty = 0; ty < th; ty++) {
    for (let tx = 0; tx < tw; tx++) {
      const ax = x0 + tx * sx;
      const ay = y0 + ty * sy;
      let r = 0;
      let g = 0;
      let b = 0;
      let wsum = 0;
      for (let y = Math.floor(ay); y < Math.ceil(ay + sy); y++) {
        const wy = Math.min(y + 1, ay + sy) - Math.max(y, ay);
        for (let x = Math.floor(ax); x < Math.ceil(ax + sx); x++) {
          const wx = Math.min(x + 1, ax + sx) - Math.max(x, ax);
          if (x < 0 || y < 0 || x >= img.width || y >= img.height || wx <= 0 || wy <= 0) continue;
          const i = (y * img.width + x) * 4;
          const k = wx * wy;
          r += img.rgba[i]! * k;
          g += img.rgba[i + 1]! * k;
          b += img.rgba[i + 2]! * k;
          wsum += k;
        }
      }
      const o = (ty * tw + tx) * 4;
      if (wsum > 0) {
        out[o] = Math.round(r / wsum);
        out[o + 1] = Math.round(g / wsum);
        out[o + 2] = Math.round(b / wsum);
        out[o + 3] = wsum >= sx * sy - 1e-6 ? 255 : 0; // outside the slide: transparent, so the pad colour shows
      }
    }
  }
  return { width: tw, height: th, rgba: out };
}

function unRle(runs: number[], n: number): Uint8Array {
  const m = new Uint8Array(n);
  let at = 0;
  runs.forEach((len, k) => {
    if (k % 2 === 1) m.fill(1, at, at + len);
    at += len;
  });
  return m;
}

describe.skipIf(!MODELS || !existsSync(join(MODELS ?? '', 'cx-tissue-seg.onnx')))('one-click tissue model on the real example slide', () => {
  it('is the pinned file and gives the publisher pipeline\'s tissue mask', async () => {
    const entry = catalogueEntry('cx-tissue-seg') as DownloadEntry;
    const bytes = new Uint8Array(readFileSync(join(MODELS!, 'cx-tissue-seg.onnx')));
    expect(bytes.byteLength).toBe(entry.onnx.bytes);
    expect(sha(bytes)).toBe(entry.onnx.sha256);
    const ort = await ortWasm();
    const session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
    const image = await decodeRasterImage(new Uint8Array(readFileSync('examples/pathology/colon_he_cptac_coad.jpg')), 'jpeg', 'example');
    const result = await runTileInference({
      manifest: parsePathologyManifest(JSON.parse(JSON.stringify(entry.manifest))),
      slideMpp: 4,
      roi: { x: 0, y: 0, width: image.width, height: image.height },
      loader: { readRegion: async (x, y, w, h, tw, th) => boxRegion(image, x, y, w, h, tw, th) },
      async runPatch(input, dims) {
        const out = await session.run({ input: new ort.Tensor('float32', input, dims) });
        const t = out.output!;
        return { data: t.data as Float32Array, dims: t.dims };
      },
    });
    const r = ref.cx_tissue_seg;
    expect([result.resultWidth, result.resultHeight]).toEqual([r.width, r.height]);
    const want = unRle(r.mask_rle, r.width * r.height);
    let inter = 0;
    let union = 0;
    let ours = 0;
    for (let i = 0; i < want.length; i++) {
      const a = result.buffer[i]! >= 128 ? 1 : 0; // heatmap byte: probability × 255
      ours += a;
      inter += a & want[i]!;
      union += a | want[i]!;
    }
    const iou = inter / union;
    console.info(`cx-tissue-seg: tissue ${(ours / want.length).toFixed(4)} (Python ${r.tissue_fraction}), IoU with the Python mask ${iou.toFixed(4)}`);
    expect(iou).toBeGreaterThan(0.98);
    expect(Math.abs(ours / want.length - r.tissue_fraction)).toBeLessThan(0.01);
  }, 120_000);
});

describe.skipIf(!MODELS || !KATHER || !existsSync(join(MODELS ?? '', 'tia-resnet18-kather100k.onnx')))(
  'exported TIAToolbox Kather100K classifier on real CRC-VAL-HE-7K patches',
  () => {
    it('gives the same class as PyTorch-exported ONNX in Python on every patch, and its accuracy', async () => {
      const bytes = new Uint8Array(readFileSync(join(MODELS!, 'tia-resnet18-kather100k.onnx')));
      const manifest = parsePathologyManifest(JSON.parse(readFileSync(join(MODELS!, 'tia-resnet18-kather100k.pathology.json'), 'utf8')));
      expect(manifest.sha256).toBe(sha(bytes));
      const entry = catalogueEntry('tia-resnet18-kather100k')!;
      expect([manifest.mpp, manifest.patch, manifest.version]).toEqual([entry.mpp, entry.patch, entry.version]);
      const ort = await ortWasm();
      const session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
      const names = Object.values((manifest.output as { labels: Record<string, string> }).labels);
      const r = ref.tia_resnet18_kather100k;
      let same = 0;
      let right = 0;
      const perClass: Record<string, [number, number]> = {};
      const diffs: number[] = [];
      for (const p of r.patches as { file: string; label: string; pred: string; p: number }[]) {
        const img = await decodeRasterImage(new Uint8Array(readFileSync(join(KATHER!, p.file))), 'jpeg', 'patch');
        const input = preprocessPatch(img.rgba, img.width, img.height, manifest);
        const out = await session.run({ input: new ort.Tensor('float32', input, [1, 3, img.height, img.width]) });
        const { label, score } = softmaxArgmax(out.output!.data as Float32Array);
        const pred = names[label]!;
        if (pred === p.pred) same++;
        if (pred === p.label) right++;
        const c = (perClass[p.label] ??= [0, 0]);
        c[0] += pred === p.label ? 1 : 0;
        c[1] += 1;
        diffs.push(Math.abs(score - p.p));
      }
      diffs.sort((a, b) => a - b);
      const n = r.patches.length;
      console.info(
        `tia-resnet18-kather100k: ${right}/${n} correct (${((100 * right) / n).toFixed(1)} %), same class as Python on ${same}/${n}; per class ` +
          Object.entries(perClass)
            .map(([k, [a, b]]) => `${k} ${a}/${b}`)
            .join(', ') +
          `; |p - p_python| median ${diffs[diffs.length >> 1]!.toFixed(4)}, max ${diffs.at(-1)!.toFixed(4)}`
      );
      expect(diffs[diffs.length >> 1]).toBeLessThan(0.01);
      // Two JPEG decoders (geotiff's here, libjpeg-turbo in Pillow) round differently and move a few
      // borderline patches (4 of 180 with onnxruntime-web 1.22 and Pillow 12); the probabilities agree.
      expect(same).toBeGreaterThanOrEqual(Math.floor(n * 0.96));
      expect(right / n).toBeCloseTo(r.accuracy, 1);
    }, 300_000);
  }
);
