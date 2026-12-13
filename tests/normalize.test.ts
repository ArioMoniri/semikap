/**
 * `zscore_volume` normalisation (ported from the released line, v0.16.2 commit 65c85e1):
 * nnU-Net's ZScoreNormalization, where each volume is standardised with its own mean and
 * standard deviation, optionally after clipping to a range. nnU-Net's default for CT is
 * CTNormalization (fixed dataset statistics, in TAMIAS a `zscore` with a fixed mean and
 * std); ZScoreNormalization is its default for other modalities, and any model whose
 * plans name it uses it. Before this such a manifest was refused. TAMIAS takes the
 * statistics on the resampled volume (as v0.16.2 did); see docs/MODEL_LOADING.md §13.
 *
 * The arrays are MADE UP and tiny (3 or 4 values) so the expected numbers can be worked out
 * by hand.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normalize, preparePreprocessing } from '../src/lib/inference/preprocess';
import { parseManifest } from '../src/lib/inference/manifest';
import { checkModelFiles, chosenFiles } from '../src/lib/registry/add-model';
import type { ModelManifest } from '../src/types';

const base = () => JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8')) as Record<string, unknown>;

describe('zscore_volume normalisation', () => {
  it('standardises with the volume’s own mean and population standard deviation', () => {
    const d = Float32Array.from([1, 2, 3, 4]);
    normalize(d, { type: 'zscore_volume' });
    // mean 2.5, population variance (2.25 + 0.25 + 0.25 + 2.25) / 4 = 1.25
    const std = Math.sqrt(1.25);
    [-1.5, -0.5, 0.5, 1.5].forEach((v, i) => expect(d[i]).toBeCloseTo(v / std, 6));
  });

  it('clips to the range first, then takes the statistics of the clipped values', () => {
    const d = Float32Array.from([-1000, 0, 100, 3000]);
    normalize(d, { type: 'zscore_volume', clip: [-100, 200] });
    const vals = [-100, 0, 100, 200];
    const mean = 50;
    const std = Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / 4);
    vals.forEach((v, i) => expect(d[i]).toBeCloseTo((v - mean) / std, 5));
  });

  it('a constant volume gives zeros, not a division by zero', () => {
    const d = Float32Array.from([5, 5, 5]);
    normalize(d, { type: 'zscore_volume' });
    expect(Array.from(d)).toEqual([0, 0, 0]);
  });

  it('is applied by the preprocessing a run goes through', () => {
    const m = parseManifest({ ...base(), normalization: { type: 'zscore_volume' } });
    const out = preparePreprocessing(Int16Array.from([1, 2, 3, 4]), [4, 1, 1], m.spacing, m);
    const std = Math.sqrt(1.25);
    [-1.5, -0.5, 0.5, 1.5].forEach((v, i) => expect(out.data[i]).toBeCloseTo(v / std, 5));
  });

  it('the manifest parser accepts it with or without a clip range, and refuses a bad range', () => {
    expect(parseManifest({ ...base(), normalization: { type: 'zscore_volume' } }).normalization).toEqual({ type: 'zscore_volume' });
    expect(parseManifest({ ...base(), normalization: { type: 'zscore_volume', clip: [-100, 200] } }).normalization).toEqual({
      type: 'zscore_volume',
      clip: [-100, 200],
    });
    for (const clip of [[5], [200, -100], [0, 0], ['a', 1], [0, Infinity], 'wide']) {
      expect(() => parseManifest({ ...base(), normalization: { type: 'zscore_volume', clip } })).toThrow(/clip/);
    }
    // A stored manifest parses to itself.
    const once: ModelManifest = parseManifest({ ...base(), normalization: { type: 'zscore_volume', clip: [-100, 200] } });
    expect(parseManifest(JSON.parse(JSON.stringify(once)))).toEqual(once);
  });

  it('the error for an unknown type lists zscore_volume', () => {
    expect(() => parseManifest({ ...base(), normalization: { type: 'percentile' } })).toThrow(/zscore_volume/);
  });

  it('adding a model: a zscore_volume manifest that also gives a mean or std gets a warning that they are ignored', async () => {
    const onnx = new File([readFileSync('examples/threshold_seg.onnx')], 'threshold_seg.onnx');
    const lines = async (normalization: unknown) => {
      const manifest = new File([JSON.stringify({ ...base(), normalization })], 'm.json');
      const c = await checkModelFiles(chosenFiles([manifest, onnx]));
      if (c.state !== 'ready') throw new Error(`not ready: ${c.state}`);
      return c.lines;
    };
    const ignored = /mean and std .*ignored/;
    for (const n of [
      { type: 'zscore_volume', mean: -500, std: 495 },
      { type: 'zscore_volume', std: 495 },
      { type: 'zscore_volume', mean: 0, clip: [-100, 200] },
    ]) {
      const warn = (await lines(n)).filter((l) => ignored.test(l.text));
      expect(warn).toHaveLength(1);
      expect(warn[0]!.tone).toBe('warning');
      expect(warn[0]!.text.length).toBeLessThanOrEqual(120);
    }
    for (const n of [{ type: 'zscore_volume' }, { type: 'zscore', mean: -500, std: 495 }]) {
      expect((await lines(n)).some((l) => ignored.test(l.text))).toBe(false);
    }
  });
});
