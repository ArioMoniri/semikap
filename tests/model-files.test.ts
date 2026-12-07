import { describe, expect, it } from 'vitest';
import { MODEL_FILE_ACCEPT, splitModelFiles } from '../src/lib/inference/model-files';

const f = (name: string) => ({ name, bytes: new Uint8Array(1) });

describe('model + manifest selection', () => {
  it('one dialog accepts the model and its manifest together', () => {
    expect(Object.values(MODEL_FILE_ACCEPT).flat().sort()).toEqual(['.json', '.onnx', '.ort']);
  });

  it('pairs a model with its manifest in either order', () => {
    expect(splitModelFiles([f('m.json'), f('m.onnx')])).toEqual({ model: f('m.onnx'), manifest: f('m.json') });
    expect(splitModelFiles([f('net.ORT'), f('net.json')])).toEqual({ model: f('net.ORT'), manifest: f('net.json') });
  });

  it('takes a model file with another suffix (it is checked when loaded)', () => {
    expect(splitModelFiles([f('weights.bin'), f('m.json')]).model?.name).toBe('weights.bin');
  });

  it('keeps one half of the pair for the next choice', () => {
    expect(splitModelFiles([f('m.onnx')])).toEqual({ model: f('m.onnx') });
    expect(splitModelFiles([f('m.json')])).toEqual({ manifest: f('m.json') });
    expect(splitModelFiles([])).toEqual({});
  });

  it('refuses more than one model or manifest, naming them', () => {
    expect(splitModelFiles([f('a.onnx'), f('b.onnx'), f('a.json')]).error).toBe(
      'Choose one model file and its manifest .json; got 2 model files (a.onnx, b.onnx).'
    );
    expect(splitModelFiles([f('a.onnx'), f('a.json'), f('b.json')]).error).toBe(
      'Choose one model file and its manifest .json; got 2 manifests (a.json, b.json).'
    );
  });
});
