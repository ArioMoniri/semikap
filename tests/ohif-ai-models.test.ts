import { describe, expect, it } from 'vitest';
import {
  OHIF_AI_CACHE,
  OHIF_AI_MODEL_BASE,
  installOhifAiModels,
  ohifAiModelSlot,
  ohifAiModelStatus,
  removeOhifAiModels,
  type CacheStorageLike,
} from '../src/lib/ohif/ai-models';
import { OHIF_AI_MODEL_BASE as VENDOR_BASE } from '../scripts/vendor-ohif.mjs';

function fakeCaches() {
  const buckets = new Map<string, Map<string, Response>>();
  const caches: CacheStorageLike = {
    async open(name) {
      const b = buckets.get(name) ?? new Map<string, Response>();
      buckets.set(name, b);
      return {
        match: async (url) => b.get(url)?.clone(),
        put: async (url, res) => void b.set(url, res),
        delete: async (url) => b.delete(url),
      };
    },
  };
  return { caches, buckets };
}

const ORIGIN = 'http://app.test';
const big = (n: number) => new Uint8Array(4096).fill(n);

describe('OHIF AI model files', () => {
  it('uses the same URL base as the vendored viewer', () => {
    expect(OHIF_AI_MODEL_BASE).toBe(VENDOR_BASE);
  });

  it('recognises the upstream file names only', () => {
    expect(ohifAiModelSlot('models/sam_vit_b_01ec64.encoder-fp16.onnx')?.key).toBe('encoder');
    expect(ohifAiModelSlot('sam_vit_b_01ec64.decoder.onnx')?.key).toBe('decoder');
    expect(ohifAiModelSlot('mobile_sam.onnx')).toBeNull();
  });

  it('installs into the "onnx" cache under the URLs OHIF requests, reports and removes them', async () => {
    const { caches, buckets } = fakeCaches();
    const opts = { caches, origin: ORIGIN };
    expect(await ohifAiModelStatus(opts)).toEqual({ encoder: false, decoder: false });
    const r = await installOhifAiModels(
      [
        { name: 'sam_vit_b_01ec64.encoder-fp16.onnx', bytes: big(1) },
        { name: 'notes.txt', bytes: big(2) },
      ],
      opts
    );
    expect(r).toEqual({ installed: ['encoder'], skipped: ['notes.txt'] });
    const url = `${ORIGIN}/ohif/__tamias__/ai/sam-b/sam_vit_b_01ec64.encoder-fp16.onnx`;
    const stored = buckets.get(OHIF_AI_CACHE)!.get(url)!;
    expect(new Uint8Array(await stored.clone().arrayBuffer())[0]).toBe(1);
    expect(await ohifAiModelStatus(opts)).toEqual({ encoder: true, decoder: false });
    await removeOhifAiModels(opts);
    expect(await ohifAiModelStatus(opts)).toEqual({ encoder: false, decoder: false });
  });

  it('rejects truncated files', async () => {
    const { caches } = fakeCaches();
    await expect(
      installOhifAiModels([{ name: 'sam_vit_b_01ec64.decoder.onnx', bytes: new Uint8Array(10) }], { caches, origin: ORIGIN })
    ).rejects.toThrow(/too small/);
  });
});
