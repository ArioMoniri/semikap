/**
 * The ONNX Runtime engine that the foundation worker uses, run here in Node with the
 * onnxruntime-web WASM backend against the committed toy models. Reference outputs come
 * from onnxruntime 1.32 (CPU, Python) on the same formula-generated pixels.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseFoundationManifest, type OrtEmbeddingManifest, type WorldModelManifest } from '../src/lib/foundation/manifest';
import { createOrtModel, embedItems, evaluateWorldModel } from '../src/lib/foundation/engines/ort-engine';
import type { ImageItem } from '../src/lib/foundation/image-source';

const dir = new URL('../examples/foundation/', import.meta.url);
const refs = JSON.parse(readFileSync(new URL('./fixtures/foundation-engine-refs.json', import.meta.url), 'utf8')) as Record<
  string,
  unknown
> & { causal: { l1: number; cosine: number; baselineMeanL1: number; baselineCopyLastL1: number } };

function bytes(name: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(name, dir)));
}

function manifest<T>(name: string): T {
  return parseFoundationManifest(JSON.parse(readFileSync(new URL(name, dir), 'utf8'))) as T;
}

function formulaImage(i: number, size: number): ImageItem {
  const data = new Uint8Array(size * size * 3);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++)
      for (let c = 0; c < 3; c++) data[(y * size + x) * 3 + c] = (37 * i + 11 * c + 3 * y + 7 * x) % 256;
  return { id: `img-${i}`, name: `img-${i}`, width: size, height: size, channels: 3, data };
}

function formulaFrame(f: number): ImageItem {
  const data = new Uint8Array(16 * 16 * 3);
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 16; x++)
      for (let c = 0; c < 3; c++)
        data[(y * 16 + x) * 3 + c] = (13 * f + 5 * c + 3 * y + 2 * x + 9 * Math.floor(x / 4) * f) % 256;
  return { id: `f${f}`, name: `f${f}`, width: 16, height: 16, channels: 3, data };
}

describe('ORT engine: embeddings', () => {
  for (const [json, onnx] of [
    ['toy_encoder.json', 'toy_encoder.onnx'],
    ['toy_encoder_int8.json', 'toy_encoder_int8.onnx'],
    ['toy_encoder_b.json', 'toy_encoder_b.onnx'],
  ] as const) {
    it(`${onnx} matches onnxruntime CPU`, async () => {
      const m = manifest<OrtEmbeddingManifest>(json);
      const model = await createOrtModel(m, { [onnx]: bytes(onnx) }, 'wasm');
      expect(model.provider).toBe('wasm');
      const items = [0, 1, 2].map((i) => formulaImage(i, 32));
      // one batch of 3, as in the reference: dynamic int8 quantisation scales depend on the batch
      const r = await embedItems(model, items, { batchSize: 3 });
      expect(r.n).toBe(3);
      expect(r.d).toBe(16);
      const want = refs[onnx] as number[][];
      for (let i = 0; i < 3; i++) for (let j = 0; j < 16; j++) expect(r.data[i * 16 + j]).toBeCloseTo(want[i]![j]!, 4);
      await model.release();
    });
  }

  it('refuses files whose sha256 does not match the manifest', async () => {
    const m = manifest<OrtEmbeddingManifest>('toy_encoder.json');
    await expect(createOrtModel(m, { 'toy_encoder.onnx': bytes('toy_encoder_b.onnx') }, 'wasm')).rejects.toThrow(
      /SHA-256/,
    );
  });

  it('names the missing file', async () => {
    const m = manifest<OrtEmbeddingManifest>('toy_encoder.json');
    await expect(createOrtModel(m, {}, 'wasm')).rejects.toThrow(/toy_encoder\.onnx/);
  });
});

describe('ORT engine: JEPA world model', () => {
  it('causal-future latent prediction error with context-only encoding', async () => {
    const m = manifest<WorldModelManifest>('toy_jepa.json');
    const model = await createOrtModel(
      m,
      {
        'toy_jepa_encoder.onnx': bytes('toy_jepa_encoder.onnx'),
        'toy_jepa_predictor.onnx': bytes('toy_jepa_predictor.onnx'),
      },
      'wasm',
    );
    const frames = [0, 1, 2, 3].map(formulaFrame);
    const r = await evaluateWorldModel(model, frames, { protocol: 'causal-future', contextFrames: 3 });
    expect(r.leaky).toBe(false);
    expect(r.contextEncoding).toBe('context-only');
    expect(r.tokenGrid).toEqual({ t: 4, h: 4, w: 4 });
    const c = r.causal!;
    expect(c.l1).toBeCloseTo(refs.causal.l1, 4);
    expect(c.cosine).toBeCloseTo(refs.causal.cosine, 4);
    expect(c.baselineMeanL1).toBeCloseTo(refs.causal.baselineMeanL1, 4);
    expect(c.baselineCopyLastL1).toBeCloseTo(refs.causal.baselineCopyLastL1, 4);
    expect(c.relativeToMean).toBeCloseTo(refs.causal.l1 / refs.causal.baselineMeanL1, 4);
    expect(c.perTargetFrameL1).toHaveLength(1);
  });

  it('mask-ratio curve with tube masks is flagged as leaky for a full-clip encoder', async () => {
    const m = manifest<WorldModelManifest>('toy_jepa.json');
    const model = await createOrtModel(
      m,
      {
        'toy_jepa_encoder.onnx': bytes('toy_jepa_encoder.onnx'),
        'toy_jepa_predictor.onnx': bytes('toy_jepa_predictor.onnx'),
      },
      'wasm',
    );
    const frames = [0, 1, 2, 3].map(formulaFrame);
    const r = await evaluateWorldModel(model, frames, { protocol: 'tube', ratios: [0.25, 0.5, 0.75], seeds: [1, 2] });
    expect(r.leaky).toBe(true);
    expect(r.curve!.map((p) => p.ratio)).toEqual([0.25, 0.5, 0.75]);
    for (const p of r.curve!) {
      expect(p.l1).toBeGreaterThan(0);
      expect(p.targets).toBe(Math.round(p.ratio * 16) * 4);
      expect(Number.isFinite(p.relativeToMean)).toBe(true);
    }
  });
});
