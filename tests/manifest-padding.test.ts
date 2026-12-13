/**
 * The manifest's sliding-window padding setting (issue #148): what the volume is padded with
 * where it is smaller than the patch. Optional; read and checked when the model is added, so
 * a wrong value is refused then, not when the model runs.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseManifest } from '../src/lib/inference/manifest';
import { checkModelFiles, chosenFiles } from '../src/lib/registry/add-model';
import { manifestWindowOptions } from '../src/lib/inference/sliding-window';

const base = () => JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8')) as Record<string, unknown>;
const withPadding = (padding: unknown) => ({ ...base(), inference: { type: 'sliding_window', patch: [64, 64, 64], overlap: 0.25, padding } });
const inference = (raw: unknown) => {
  const m = parseManifest(raw);
  if (m.inference.type !== 'sliding_window') throw new Error('expected a sliding-window manifest');
  return m.inference;
};

describe('manifest "inference.padding"', () => {
  it('may be left out: nothing is stored, and the run pads with the constant 0', () => {
    const inf = inference(base());
    expect(inf).toEqual({ type: 'sliding_window', patch: [64, 64, 64], overlap: 0.25 });
    expect(manifestWindowOptions(inf)).toEqual({ patch: [64, 64, 64], overlap: 0.25, padding: { mode: 'constant', value: 0 } });
  });

  it('accepts "constant" (value 0), a constant with its value, and "edge"', () => {
    // A stored manifest parses to itself.
    for (const p of ['constant', 'edge', { mode: 'constant', value: 2 }]) {
      const once = parseManifest(withPadding(p));
      expect(parseManifest(JSON.parse(JSON.stringify(once)))).toEqual(once);
    }
    expect(inference(withPadding('constant')).padding).toEqual({ mode: 'constant', value: 0 });
    expect(inference(withPadding({ mode: 'constant', value: -1.25 })).padding).toEqual({ mode: 'constant', value: -1.25 });
    expect(inference(withPadding({ mode: 'constant', value: 0 })).padding).toEqual({ mode: 'constant', value: 0 });
    expect(inference(withPadding('edge')).padding).toEqual({ mode: 'edge' });
    // The form the app stores it in (and writes into a reproducibility export) reads back the same.
    expect(inference(withPadding({ mode: 'edge' })).padding).toEqual({ mode: 'edge' });
    expect(manifestWindowOptions(inference(withPadding('edge'))).padding).toEqual({ mode: 'edge' });
    expect(manifestWindowOptions(inference(withPadding({ mode: 'constant', value: 0.5 }))).padding).toEqual({ mode: 'constant', value: 0.5 });
  });

  it('refuses anything else with a plain message', () => {
    const message = 'Manifest "inference.padding" must be "constant", "edge" or {"mode": "constant", "value": <number>}.';
    for (const bad of ['reflect', 'Edge', 'zero', 0, null, true, [], { mode: 'edge', value: 0 }, { mode: 'reflect', value: 0 }, { value: 0 }, { mode: 'constant', value: 0, extra: 1 }]) {
      expect(() => parseManifest(withPadding(bad)), JSON.stringify(bad)).toThrow(message);
    }
    for (const value of ['0', null, undefined]) {
      expect(() => parseManifest(withPadding({ mode: 'constant', value })), String(value)).toThrow(
        'Manifest "inference.padding.value" must be a finite number.'
      );
    }
  });

  it('is refused on a whole-volume model, which is never padded', () => {
    expect(() => parseManifest({ ...base(), inference: { type: 'whole', padding: 'edge' } })).toThrow(
      'Manifest "inference.padding" is for "sliding_window" models only; a whole-volume model is not padded.'
    );
  });

  it('a wrong value is refused when the model is added, before it is saved', async () => {
    const files = chosenFiles([
      new File([JSON.stringify(withPadding('reflect'))], 'threshold_seg.json'),
      new File([readFileSync('examples/threshold_seg.onnx')], 'threshold_seg.onnx'),
    ]);
    const c = await checkModelFiles(files);
    expect(c.state).toBe('invalid');
    expect(c.state === 'invalid' && c.message).toBe(
      'The manifest was not accepted. threshold_seg.json: Manifest "inference.padding" must be "constant", "edge" or {"mode": "constant", "value": <number>}.'
    );
    const ok = await checkModelFiles(
      chosenFiles([new File([JSON.stringify(withPadding('edge'))], 'threshold_seg.json'), new File([readFileSync('examples/threshold_seg.onnx')], 'threshold_seg.onnx')])
    );
    expect(ok.state).toBe('ready');
    if (ok.state !== 'ready' || ok.family !== 'task' || ok.viewer !== 'radiology') throw new Error('not a radiology model');
    expect(ok.manifest.inference).toEqual({ type: 'sliding_window', patch: [64, 64, 64], overlap: 0.25, padding: { mode: 'edge' } });
  });
});
