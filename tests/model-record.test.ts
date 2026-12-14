import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { validateOnnx } from '../src/lib/registry/onnx-validate';
import { registerModel, type RegistryEntry } from '../src/lib/registry/registry';
import { buildModelRecord, modelRecordFileName } from '../src/lib/registry/model-record';
import type { KVStore } from '../src/lib/workspace/profiles';
import type { ModelManifest } from '../src/types';

function memStore(): KVStore {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
  };
}

const manifest = JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8')) as ModelManifest;
const bytes = new Uint8Array(readFileSync('examples/threshold_seg.onnx'));

function register(extra: Partial<Parameters<typeof registerModel>[1]> = {}): RegistryEntry {
  return registerModel(
    'p1',
    {
      hash: 'ab'.repeat(32),
      manifest,
      validation: validateOnnx(bytes),
      sourceUrl: 'https://example.org/threshold',
      intendedUse: 'Demonstration of the pipeline.',
      limitations: 'Not a trained model.',
      ...extra,
    },
    memStore()
  );
}

describe('registerModel stores the full model contract', () => {
  it('keeps task, input and output tensors, pre- and post-processing and the runtime check', () => {
    const e = register();
    expect(e.task).toBe('segmentation');
    expect(e.validation.inputTensors).toEqual([{ name: 'voxels', elemTypeName: 'float32', shape: [1, 1, 'z', 'y', 'x'] }]);
    expect(e.validation.outputTensors?.length).toBe(1);
    expect(e.preprocessing).toEqual({
      spacing: manifest.spacing,
      orientation: manifest.orientation ?? 'native',
      normalization: manifest.normalization,
      inference: manifest.inference,
    });
    expect(e.postprocessing).toEqual({
      outputType: 'segmentation',
      labels: manifest.output.labels,
      steps: 'argmax over output channels, then nearest-neighbour resampling to the source grid',
    });
    expect(e.runtime?.wasm).toBe('ok');
    expect(e.runtime?.volumePipelineFits).toBe(true);
  });
});

describe('buildModelRecord', () => {
  it('collects every field of the plan, in one versioned object', () => {
    const r = buildModelRecord(register(), '2026-12-07T10:00:00.000Z');
    expect(r.schema).toBe('tamias.modelrecord.v1');
    expect(r).toMatchObject({
      name: manifest.name,
      task: 'segmentation',
      version: manifest.version,
      licence: manifest.license,
      sourceUrl: 'https://example.org/threshold',
      sha256: 'ab'.repeat(32),
      intendedUse: 'Demonstration of the pipeline.',
      limitations: 'Not a trained model.',
      generatedAt: '2026-12-07T10:00:00.000Z',
    });
    expect(r.onnx.opset).toBe(13);
    expect(r.onnx.inputs[0]!.shape).toEqual([1, 1, 'z', 'y', 'x']);
    expect(r.preprocessing?.normalization).toEqual(manifest.normalization);
    expect(r.postprocessing?.outputType).toBe('segmentation');
    expect(r.runtime?.webgpu).toBeDefined();
    expect(r.missing).toEqual([]);
  });

  it('lists what an older or sparse entry does not record', () => {
    const e = register({ sourceUrl: undefined, intendedUse: undefined, limitations: undefined });
    const old: RegistryEntry = { ...e };
    delete old.task;
    delete old.preprocessing;
    delete old.postprocessing;
    delete old.runtime;
    delete old.sourceUrl;
    const r = buildModelRecord(old, '2026-12-07T10:00:00.000Z');
    expect(r.missing).toEqual([
      'task',
      'source URL',
      'intended use',
      'limitations',
      'pre-processing profile',
      'post-processing profile',
      'browser runtime check',
    ]);
  });

  it('names the download after the model', () => {
    expect(modelRecordFileName({ name: 'Liver vessels / v2', version: '1.0' })).toBe('model-record-Liver_vessels_v2-1.0.json');
  });
});
