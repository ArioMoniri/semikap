/**
 * V-JEPA 2 encoders as image embedders: still images repeated over the frames of a
 * clip (layout NTCHW), resized by shortest edge and centre-cropped like the Hugging Face
 * VJEPA2 video processor, run through the app's ONNX Runtime engine.
 *
 * The toy case uses the committed toy JEPA encoder; reference values come from
 * scripts/vjepa2/reference_embeddings.py (NumPy preprocessing written independently of
 * preprocess.ts, onnxruntime CPU). The real-weights case is opt-in:
 *
 *   VJEPA2_ONNX_DIR=/path/with/model.onnx+model.onnx_data npx vitest run tests/foundation-vjepa2.test.ts
 *
 * with the two files of abdelstark/vjepa2-vitl-fpc2-256-onnx at the pinned revision. Its
 * references (tests/fixtures/vjepa2-vitl-fpc2-refs.json) came from
 * scripts/vjepa2/reference_embeddings.py --size 256 --shortest-edge 292 --frames 2
 * --width 320 --height 300 --count 2 --keep 16 on the same files.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFoundationManifest, type OrtEmbeddingManifest, type WorldModelManifest } from '../src/lib/foundation/manifest';
import { imageToTensor } from '../src/lib/foundation/preprocess';
import { createOrtModel, embedItems, evaluateWorldModel } from '../src/lib/foundation/engines/ort-engine';
import { requiredFiles } from '../src/lib/foundation/hub';
import { recommendedFoundationModels } from '../src/lib/registry/recommended';
import type { ImageItem } from '../src/lib/foundation/image-source';

const LICENSE = { spdx: 'Apache-2.0', name: 'Apache-2.0', nonCommercial: false, gated: false, clinicalUse: 'research-only' };

function formulaImage(i: number, width: number, height: number): ImageItem {
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      for (let c = 0; c < 3; c++) data[(y * width + x) * 3 + c] = (37 * i + 11 * c + 3 * y + 7 * x) % 256;
  return { id: `img-${i}`, name: `img-${i}`, width, height, channels: 3, data };
}

function sequenceManifest(extra: Record<string, unknown> = {}, input: Record<string, unknown> = {}) {
  return {
    schema: 'tamias.foundation.v1',
    task: 'embedding',
    runtime: 'ort',
    name: 'Toy video encoder',
    version: '1',
    license: LICENSE,
    files: [{ role: 'encoder', path: 'toy_jepa_encoder.onnx' }],
    input: {
      kind: 'image-sequence',
      name: 'pixel_values_videos',
      layout: 'NTCHW',
      frames: 2,
      tubeletSize: 1,
      size: [16, 16],
      resize: { shortestEdge: 18 },
      channels: 3,
      rescale: 1 / 255,
      mean: [0.5, 0.5, 0.5],
      std: [0.5, 0.5, 0.5],
      ...input,
    },
    output: { name: 'last_hidden_state', pool: 'mean', dim: 8, normalize: false },
    maxBatch: 1,
    ...extra,
  };
}

describe('manifest: image-sequence encoders and shortest-edge resize', () => {
  it('parses a video encoder used on still images', () => {
    const m = parseFoundationManifest(sequenceManifest()) as OrtEmbeddingManifest;
    expect(m.input.kind).toBe('image-sequence');
    expect(m.input.resize).toEqual({ shortestEdge: 18 });
    expect(m.maxBatch).toBe(1);
  });

  it('rejects a resize edge smaller than the crop', () => {
    expect(() => parseFoundationManifest(sequenceManifest({}, { resize: { shortestEdge: 12 } }))).toThrow(/input\.resize\.shortestEdge/);
    expect(() => parseFoundationManifest(sequenceManifest({ maxBatch: 0 }))).toThrow(/maxBatch/);
  });
});

describe('preprocess: shortest-edge resize, then centre crop', () => {
  const spec = (shortestEdge: number, size: [number, number]) =>
    ({
      kind: 'image',
      name: 'x',
      layout: 'NCHW',
      size,
      resize: { shortestEdge },
      channels: 1,
      rescale: 1,
      mean: [0],
      std: [1],
    }) as const;

  it('crops the centre when no scaling is needed', () => {
    // 4 x 2 grey image, values = x + 10 y; shortest edge 2 -> no resize; crop 2 x 2 at x = 1
    const data = new Uint8Array([0, 1, 2, 3, 10, 11, 12, 13]);
    const t = imageToTensor({ id: 'a', name: 'a', width: 4, height: 2, channels: 1, data }, spec(2, [2, 2]));
    expect(Array.from(t)).toEqual([1, 2, 11, 12]);
  });

  it('keeps the aspect ratio: a wide image is scaled by its height', () => {
    // 8 x 4 image, value = x (constant along y); shortest edge 2 -> 4 x 2, crop 2 x 2 at x = 1.
    // Half-pixel bilinear: resized column j samples source x = (j + 0.5) * 2 - 0.5 = 2j + 0.5.
    const data = new Uint8Array(32);
    for (let y = 0; y < 4; y++) for (let x = 0; x < 8; x++) data[y * 8 + x] = x * 10;
    const t = imageToTensor({ id: 'a', name: 'a', width: 8, height: 4, channels: 1, data }, spec(2, [2, 2]));
    // columns 1 and 2 of the resized image: x = 2.5 and 4.5 -> 25 and 45
    expect(Array.from(t)).toEqual([25, 45, 25, 45]);
  });
});

describe('ORT engine: image-sequence embeddings', () => {
  const refs = JSON.parse(readFileSync(new URL('./fixtures/foundation-sequence-embedding-refs.json', import.meta.url), 'utf8')) as {
    width: number;
    height: number;
    embeddings: { values: number[] }[];
  };

  it('repeats each image over the clip frames and mean-pools the tokens (matches onnxruntime CPU)', async () => {
    const m = parseFoundationManifest(sequenceManifest()) as OrtEmbeddingManifest;
    const bytes = new Uint8Array(readFileSync(new URL('../examples/foundation/toy_jepa_encoder.onnx', import.meta.url)));
    const model = await createOrtModel(m, { 'toy_jepa_encoder.onnx': bytes }, 'wasm');
    const items = refs.embeddings.map((_, i) => formulaImage(i, refs.width, refs.height));
    const r = await embedItems(model, items);
    expect(r.n).toBe(3);
    expect(r.d).toBe(8);
    expect(r.pooling).toBe('mean');
    refs.embeddings.forEach((e, i) => e.values.forEach((v, j) => expect(r.data[i * 8 + j]).toBeCloseTo(v, 4)));
    await model.release();
  });
});

describe('V-JEPA 2 in the recommended catalogue', () => {
  it('lists the encoder-only ONNX export with its licence and both files', () => {
    const v = recommendedFoundationModels().find((r) => r.id === 'vjepa2-vitl-encoder')!;
    expect(v).toBeDefined();
    const m = v.manifest as OrtEmbeddingManifest;
    expect(m.runtime).toBe('ort');
    expect(m.input).toMatchObject({ kind: 'image-sequence', frames: 2, tubeletSize: 2, size: [256, 256], resize: { shortestEdge: 292 } });
    expect(m.output).toMatchObject({ pool: 'mean', dim: 1024 });
    expect(m.maxBatch).toBe(1);
    expect(m.source?.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(requiredFiles(m)).toEqual(['model.onnx', 'model.onnx_data']);
    expect(v.license.nonCommercial).toBe(true);
    expect(v.licenseTags).toContain('non-commercial');
  });
});

describe('scripts/vjepa2/export_vjepa2_onnx.py manifests', () => {
  // Written by build_manifest() in the export script (see the fixture's regeneration note in
  // docs/FOUNDATION_MODELS.md), so a manifest the script emits loads in the app.
  const fx = JSON.parse(readFileSync(new URL('./fixtures/vjepa2-export-manifests.json', import.meta.url), 'utf8')) as Record<string, unknown>;

  it('world-model manifest: encoder + predictor, grid matches the clip', () => {
    const m = parseFoundationManifest(fx.worldModel);
    expect(m.task).toBe('world-model');
    if (m.task !== 'world-model') return;
    expect(m.tokens.grid).toEqual([8, 16, 16]);
    expect(m.predictor.contextLeak).toBe(true);
    expect(m.input.resize).toEqual({ shortestEdge: 292 });
    expect(m.license.nonCommercial).toBe(false);
    expect(m.source?.revision).toMatch(/^[0-9a-f]{40}$/);
  });

  it('encoder-only manifest is an embedding model like the catalogue entry', () => {
    const m = parseFoundationManifest(fx.embedding) as OrtEmbeddingManifest;
    expect(m.task).toBe('embedding');
    expect(m.output).toMatchObject({ pool: 'mean', dim: 1024 });
    expect(m.input.kind).toBe('image-sequence');
    expect(m.maxBatch).toBe(1);
  });

  it('self-test manifest is marked as not for clinical use', () => {
    const m = parseFoundationManifest(fx.selfTest);
    expect(m.license.clinicalUse).toBe('prohibited');
    expect(m.source).toBeUndefined();
  });
});

/**
 * Opt-in: a folder written by scripts/vjepa2/export_vjepa2_onnx.py (encoder + predictor and
 * tamias-manifest.json), run as a world model through the app's engine:
 *
 *   VJEPA2_EXPORT_DIR=out/vjepa2-vitl npx vitest run tests/foundation-vjepa2.test.ts
 */
const EXPORT = process.env.VJEPA2_EXPORT_DIR;
describe.skipIf(!EXPORT)('V-JEPA 2 export from scripts/vjepa2, as a world model (opt-in)', () => {
  it('loads the written manifest and predicts future frames of a clip', { timeout: 1_800_000 }, async () => {
    const m = parseFoundationManifest(JSON.parse(readFileSync(join(EXPORT!, 'tamias-manifest.json'), 'utf8'))) as WorldModelManifest;
    expect(m.task).toBe('world-model');
    const files = Object.fromEntries(m.files.map((f) => [f.path, new Uint8Array(readFileSync(join(EXPORT!, f.path)))]));
    const model = await createOrtModel(m, files, 'wasm');
    const frames = [0, 1, 2, 3].map((i) => formulaImage(i, 320, 300));
    const r = await evaluateWorldModel(model, frames, { protocol: 'causal-future', contextFrames: 2 });
    expect(r.tokenGrid).toEqual({ t: 2, h: 16, w: 16 });
    expect(r.dim).toBe(1024);
    expect(r.contextEncoding).toBe('context-only');
    const c = r.causal!;
    expect(c.targets).toBe(256);
    for (const v of [c.l1, c.cosine, c.baselineMeanL1, c.baselineCopyLastL1]) expect(Number.isFinite(v)).toBe(true);
    console.log(
      `V-JEPA 2 export: L1 ${c.l1.toFixed(4)}, cosine ${c.cosine.toFixed(4)}, mean-context L1 ${c.baselineMeanL1.toFixed(4)}, ` +
        `copy-last L1 ${c.baselineCopyLastL1.toFixed(4)}; encoder ${r.encoderMs.toFixed(0)} ms, predictor ${r.predictorMs.toFixed(0)} ms`,
    );
    await model.release();
  });
});

const REAL = process.env.VJEPA2_ONNX_DIR;
describe.skipIf(!REAL)('V-JEPA 2 ViT-L encoder, real weights (opt-in)', () => {
  it('matches onnxruntime CPU on the same images', { timeout: 900_000 }, async () => {
    const entry = recommendedFoundationModels().find((r) => r.id === 'vjepa2-vitl-encoder')!;
    const m = entry.manifest as OrtEmbeddingManifest;
    const files = {
      'model.onnx': new Uint8Array(readFileSync(join(REAL!, 'model.onnx'))),
      'model.onnx_data': new Uint8Array(readFileSync(join(REAL!, 'model.onnx_data'))),
    };
    const model = await createOrtModel(m, files, 'wasm');
    const refsPath = process.env.VJEPA2_REFS ?? new URL('./fixtures/vjepa2-vitl-fpc2-refs.json', import.meta.url);
    expect(existsSync(refsPath)).toBe(true);
    const refs = JSON.parse(readFileSync(refsPath, 'utf8')) as { width: number; height: number; embeddings: { norm: number; values: number[] }[] };
    const items = refs.embeddings.map((_, i) => formulaImage(i, refs.width, refs.height));
    const r = await embedItems(model, items);
    expect(r.d).toBe(1024);
    refs.embeddings.forEach((e, i) => {
      const row = r.data.subarray(i * 1024, (i + 1) * 1024);
      expect(Math.hypot(...row)).toBeCloseTo(e.norm, 2);
      e.values.forEach((v, j) => expect(row[j]).toBeCloseTo(v, 3));
    });
    console.log(`V-JEPA 2 encoder: ${(r.inferMs / r.n).toFixed(0)} ms per image on ${model.provider}, load ${model.loadMs.toFixed(0)} ms`);
    await model.release();
  });
});
