/**
 * Transformers.js runs with remote models disabled: every file it asks for is served
 * from files the user picked or downloaded (registered per model id). Anything else is
 * refused, so the worker cannot reach the network.
 */
import { describe, expect, it } from 'vitest';
import {
  LOCAL_MODEL_PREFIX,
  buildChatMessages,
  createLocalFetch,
  localModelId,
  poolOutputs,
} from '../src/lib/foundation/engines/tjs-local';
import { deviceChain } from '../src/lib/foundation/engines/device';

describe('pooling model outputs', () => {
  const hidden = { dims: [1, 3, 2], data: Float32Array.from([1, 2, 3, 4, 5, 9]) };
  it('uses the pooler output when there is one', () => {
    const r = poolOutputs({ pooler_output: { dims: [1, 2], data: Float32Array.from([7, 8]) }, last_hidden_state: hidden }, 'pooler');
    expect([...r.vector]).toEqual([7, 8]);
    expect(r.pooling).toBe('pooler');
  });
  it('falls back to the CLS token (not the mean) for ViTs without a pooler, and says so', () => {
    const r = poolOutputs({ last_hidden_state: hidden }, 'pooler');
    expect([...r.vector]).toEqual([1, 2]);
    expect(r.pooling).toBe('cls (model has no pooler output)');
  });
  it('mean and cls pooling over tokens', () => {
    expect([...poolOutputs({ last_hidden_state: hidden }, 'mean').vector]).toEqual([3, 5]);
    expect(poolOutputs({ last_hidden_state: hidden }, 'cls').pooling).toBe('cls');
  });
  it('throws without token outputs', () => {
    expect(() => poolOutputs({ logits: hidden }, 'mean')).toThrow(/logits/);
  });
});

describe('device choice', () => {
  it('WebGPU only when an adapter is actually available', async () => {
    const ok = { requestAdapter: async () => ({}) };
    const none = { requestAdapter: async () => null };
    const broken = { requestAdapter: async () => Promise.reject(new Error('GPU process crashed')) };
    expect(await deviceChain('auto', ok)).toEqual(['webgpu', 'wasm']);
    expect(await deviceChain('webgpu', ok)).toEqual(['webgpu', 'wasm']);
    expect(await deviceChain('auto', none)).toEqual(['wasm']);
    expect(await deviceChain('auto', broken)).toEqual(['wasm']);
    expect(await deviceChain('auto', undefined)).toEqual(['wasm']);
    expect(await deviceChain('wasm', ok)).toEqual(['wasm']);
  });
});

describe('local model ids', () => {
  it('produce ids Transformers.js accepts as hub ids', () => {
    expect(localModelId('SmolVLM 256M Instruct', 'q4f16 / main')).toBe('local/SmolVLM-256M-Instruct_q4f16-main');
    expect(localModelId('a..b', 'c--d')).not.toMatch(/\.\.|--/);
  });
});

describe('local fetch', () => {
  const files = new Map([
    ['config.json', new Blob(['{"model_type":"dinov2"}'])],
    ['onnx/model_fp16.onnx', new Blob([new Uint8Array([1, 2, 3])])],
  ]);
  const registry = new Map([['local/dino_1', files]]);
  const passthroughCalls: string[] = [];
  const f = createLocalFetch(registry, {
    origin: 'http://127.0.0.1:5199',
    passthroughPrefixes: ['/ort-tjs/'],
    fetch: async (u) => {
      passthroughCalls.push(String(u));
      return new Response('wasm');
    },
  });

  it('serves registered files with a content length', async () => {
    const r = await f(`${LOCAL_MODEL_PREFIX}local/dino_1/config.json`);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('{"model_type":"dinov2"}');
    const b = await f(`${LOCAL_MODEL_PREFIX}local/dino_1/onnx/model_fp16.onnx`);
    expect(b.headers.get('content-length')).toBe('3');
  });

  it('answers 404 for files the model folder does not have', async () => {
    expect((await f(`${LOCAL_MODEL_PREFIX}local/dino_1/tokenizer.json`)).status).toBe(404);
    expect((await f(`${LOCAL_MODEL_PREFIX}local/other/config.json`)).status).toBe(404);
  });

  it('passes same-origin runtime files through and refuses everything else', async () => {
    await f('http://127.0.0.1:5199/ort-tjs/ort-wasm-simd-threaded.asyncify.wasm');
    expect(passthroughCalls).toHaveLength(1);
    await expect(f('https://huggingface.co/x/y/resolve/main/config.json')).rejects.toThrow(/blocked/);
    await expect(f('https://cdn.jsdelivr.net/npm/onnxruntime-web/dist/x.wasm')).rejects.toThrow(/blocked/);
    await expect(f('http://127.0.0.1:5199/other/file')).rejects.toThrow(/blocked/);
  });
});

describe('chat messages', () => {
  it('one image token per image, then the prompt; optional system turn', () => {
    expect(buildChatMessages('Is there an effusion?', 2, 'You are a radiologist.')).toEqual([
      { role: 'system', content: [{ type: 'text', text: 'You are a radiologist.' }] },
      {
        role: 'user',
        content: [{ type: 'image' }, { type: 'image' }, { type: 'text', text: 'Is there an effusion?' }],
      },
    ]);
    expect(buildChatMessages('Describe.', 1)).toHaveLength(1);
  });
});
