import { describe, expect, it } from 'vitest';
import {
  preprocessPatch,
  runTileInference,
  softmaxArgmax,
  type PatchOutput,
} from '../src/lib/pathology/tile-inference';
import type { PathologyManifest } from '../src/types';

function manifest(over: Partial<PathologyManifest> = {}): PathologyManifest {
  return {
    name: 'test',
    version: '1',
    license: 'CC0',
    mpp: 1,
    patch: [256, 256],
    stride: [256, 256],
    channelOrder: 'rgb',
    normalization: { type: 'none' },
    output: { type: 'segmentation', labels: { 0: 'bg', 1: 'fg' } },
    preferredEP: 'wasm',
    ...over,
  };
}

/** Fake slide: R channel = floor(level-0 x / 2), transparent outside. */
function fakeLoader(slideW: number, slideH: number) {
  const calls: number[][] = [];
  return {
    calls,
    async readRegion(x0: number, y0: number, w: number, h: number, tw: number, th: number) {
      calls.push([x0, y0, w, h, tw, th]);
      const rgba = new Uint8ClampedArray(tw * th * 4);
      for (let ty = 0; ty < th; ty++) {
        for (let tx = 0; tx < tw; tx++) {
          const sx = x0 + (tx * w) / tw;
          const sy = y0 + (ty * h) / th;
          if (sx >= slideW || sy >= slideH) continue;
          const o = (ty * tw + tx) * 4;
          rgba[o] = Math.floor(sx / 2);
          rgba[o + 3] = 255;
        }
      }
      return { width: tw, height: th, rgba };
    },
  };
}

/** Two-class "model": class 1 wins where input channel 0 > threshold. */
function thresholdModel(threshold: number) {
  return async (input: Float32Array, dims: [1, 3, number, number]): Promise<PatchOutput> => {
    const [, , h, w] = dims;
    const n = h * w;
    const data = new Float32Array(2 * n);
    data.fill(threshold, 0, n);
    data.set(input.subarray(0, n), n);
    return { data, dims: [1, 2, h, w] };
  };
}

describe('runTileInference', () => {
  it('reads edge patches at full size instead of stretching them', async () => {
    const loader = fakeLoader(300, 200);
    const res = await runTileInference({
      loader,
      manifest: manifest(),
      roi: { x: 0, y: 0, width: 300, height: 200 },
      slideMpp: 1,
      runPatch: thresholdModel(140.5 / 255),
    });
    expect(loader.calls).toEqual([
      [0, 0, 256, 256, 256, 256],
      [256, 0, 256, 256, 256, 256],
    ]);
    expect(res.resultWidth).toBe(300);
    expect(res.resultHeight).toBe(200);
    // floor(x/2) > 140.5  <=>  x >= 282, including inside the edge patch.
    const row = Array.from(res.buffer.subarray(150 * 300 + 270, 150 * 300 + 300));
    expect(row).toEqual(Array.from({ length: 30 }, (_, i) => (270 + i >= 282 ? 1 : 0)));
  });

  it('rescales patches when the slide MPP differs from the model MPP', async () => {
    const loader = fakeLoader(1000, 1000);
    const res = await runTileInference({
      loader,
      manifest: manifest({ patch: [100, 100], stride: [100, 100] }),
      roi: { x: 0, y: 0, width: 400, height: 200 },
      slideMpp: 0.5,
      runPatch: thresholdModel(0),
    });
    expect(res.resultWidth).toBe(200);
    expect(res.resultHeight).toBe(100);
    expect(loader.calls[1]).toEqual([200, 0, 200, 200, 100, 100]);
  });

  it('averages heatmap scores where patches overlap', async () => {
    let call = 0;
    const res = await runTileInference({
      loader: fakeLoader(6, 4),
      manifest: manifest({
        patch: [4, 4],
        stride: [2, 2],
        output: { type: 'heatmap', label: 'tumour' },
      }),
      roi: { x: 0, y: 0, width: 6, height: 4 },
      slideMpp: 1,
      runPatch: async (_input, dims) => {
        const value = call++ === 0 ? 1 : 0;
        return {
          data: new Float32Array(dims[2] * dims[3]).fill(value),
          dims: [1, 1, dims[2], dims[3]],
        };
      },
    });
    expect(Array.from(res.buffer.subarray(0, 6))).toEqual([255, 255, 128, 128, 0, 0]);
  });

  it('reports a softmax probability per classified patch', async () => {
    const res = await runTileInference({
      loader: fakeLoader(256, 256),
      manifest: manifest({
        output: { type: 'classification', labels: { 0: 'normal', 1: 'tumour' } },
      }),
      roi: { x: 0, y: 0, width: 256, height: 256 },
      slideMpp: 1,
      runPatch: async () => ({ data: new Float32Array([0, Math.log(3)]), dims: [1, 2] }),
    });
    expect(res.patches).toHaveLength(1);
    expect(res.patches![0]!.label).toBe(1);
    expect(res.patches![0]!.score).toBeCloseTo(0.75);
    expect(res.buffer[0]).toBe(1);
  });

  it('maps detection points back to level-0 pixels', async () => {
    const res = await runTileInference({
      loader: fakeLoader(1000, 1000),
      manifest: manifest({
        patch: [100, 100],
        stride: [100, 100],
        output: { type: 'detection', labels: { 1: 'mitosis' } },
      }),
      roi: { x: 0, y: 0, width: 200, height: 200 },
      slideMpp: 0.5,
      runPatch: async () => ({ data: new Float32Array([10, 20, 0.9, 1]), dims: [1, 1, 4] }),
    });
    expect(res.patches).toEqual([
      { x: 20, y: 40, width: 1, height: 1, label: 1, score: expect.closeTo(0.9) },
    ]);
    // The overlay needs a full-size buffer: detections become small markers.
    expect(res.buffer.length).toBe(res.resultWidth * res.resultHeight);
    expect(res.buffer[20 * res.resultWidth + 10]).toBe(1);
    expect(res.buffer[0]).toBe(255);
  });

  it('pads the part of an edge patch outside the slide with white by default', async () => {
    const inputs: Float32Array[] = [];
    await runTileInference({
      loader: fakeLoader(4, 4),
      manifest: manifest({ patch: [8, 8], stride: [8, 8] }),
      roi: { x: 0, y: 0, width: 4, height: 4 },
      slideMpp: 1,
      runPatch: async (input, dims) => {
        inputs.push(input.slice());
        return thresholdModel(0)(input, dims);
      },
    });
    const n = 64;
    // Pixel (6, 6) is outside the 4 x 4 slide: R, G and B are 1.0 (white).
    const i = 6 * 8 + 6;
    expect([inputs[0]![i], inputs[0]![n + i], inputs[0]![2 * n + i]]).toEqual([1, 1, 1]);
    // Pixel (1, 1) is inside: R = floor(1 / 2) = 0, G = B = 0.
    expect(inputs[0]![9]).toBe(0);
  });

  it('pads with the manifest padColor', async () => {
    const inputs: Float32Array[] = [];
    await runTileInference({
      loader: fakeLoader(4, 4),
      manifest: manifest({ patch: [8, 8], stride: [8, 8], padColor: '#000000' }),
      roi: { x: 0, y: 0, width: 4, height: 4 },
      slideMpp: 1,
      runPatch: async (input, dims) => {
        inputs.push(input.slice());
        return thresholdModel(0)(input, dims);
      },
    });
    expect(inputs[0]![6 * 8 + 6]).toBe(0);
  });

  it.each([
    ['softmax', [0, Math.log(3)], 1, 0.75],
    ['none', [0.2, 0.7], 1, 0.7],
    ['sigmoid', [-2, 1], 1, 1 / (1 + Math.exp(-1))],
  ] as const)('classification applies activation %s', async (activation, logits, label, score) => {
    const res = await runTileInference({
      loader: fakeLoader(256, 256),
      manifest: manifest({
        activation,
        output: { type: 'classification', labels: { 0: 'normal', 1: 'tumour' } },
      }),
      roi: { x: 0, y: 0, width: 256, height: 256 },
      slideMpp: 1,
      runPatch: async () => ({ data: new Float32Array(logits), dims: [1, 2] }),
    });
    expect(res.patches![0]!.label).toBe(label);
    expect(res.patches![0]!.score).toBeCloseTo(score);
  });

  it('treats a single sigmoid output as the positive class probability', async () => {
    const res = await runTileInference({
      loader: fakeLoader(256, 256),
      manifest: manifest({
        activation: 'sigmoid',
        output: { type: 'classification', labels: { 0: 'normal', 1: 'tumour' } },
      }),
      roi: { x: 0, y: 0, width: 256, height: 256 },
      slideMpp: 1,
      runPatch: async () => ({ data: new Float32Array([-Math.log(3)]), dims: [1, 1] }),
    });
    // sigmoid(-ln 3) = 0.25 → class 0 with probability 0.75.
    expect(res.patches![0]!.label).toBe(0);
    expect(res.patches![0]!.score).toBeCloseTo(0.75);
    expect(res.transparentLabel).toBeNull();
  });

  it('rejects softmax over a single output channel', async () => {
    await expect(
      runTileInference({
        loader: fakeLoader(256, 256),
        manifest: manifest({
          activation: 'softmax',
          output: { type: 'classification', labels: { 0: 'normal', 1: 'tumour' } },
        }),
        roi: { x: 0, y: 0, width: 256, height: 256 },
        slideMpp: 1,
        runPatch: async () => ({ data: new Float32Array([0.3]), dims: [1, 1] }),
      })
    ).rejects.toThrow(/single output.*sigmoid/);
  });

  it('reads the heatmap from the last channel (the positive class)', async () => {
    const res = await runTileInference({
      loader: fakeLoader(2, 1),
      manifest: manifest({
        patch: [2, 1],
        stride: [2, 1],
        activation: 'softmax',
        output: { type: 'heatmap', label: 'tumour' },
      }),
      roi: { x: 0, y: 0, width: 2, height: 1 },
      slideMpp: 1,
      // Two channels, two pixels: logits (0, ln 3) and (ln 3, 0).
      runPatch: async () => ({
        data: new Float32Array([0, Math.log(3), Math.log(3), 0]),
        dims: [1, 2, 1, 2],
      }),
    });
    expect(Array.from(res.buffer)).toEqual([Math.round(0.75 * 255), Math.round(0.25 * 255)]);
  });

  it('keeps class 0 visible for classification and segmentation background transparent', async () => {
    const cls = await runTileInference({
      loader: fakeLoader(256, 256),
      manifest: manifest({ output: { type: 'classification', labels: { 0: 'a', 1: 'b' } } }),
      roi: { x: 0, y: 0, width: 256, height: 256 },
      slideMpp: 1,
      runPatch: async () => ({ data: new Float32Array([1, 0]), dims: [1, 2] }),
    });
    expect(cls.transparentLabel).toBeNull();
    const seg = await runTileInference({
      loader: fakeLoader(256, 256),
      manifest: manifest(),
      roi: { x: 0, y: 0, width: 256, height: 256 },
      slideMpp: 1,
      runPatch: thresholdModel(0),
    });
    expect(seg.transparentLabel).toBe(0);
    const custom = await runTileInference({
      loader: fakeLoader(256, 256),
      manifest: manifest({
        output: { type: 'segmentation', labels: { 0: 'x', 1: 'y', 2: 'z' }, transparentLabel: 2 },
      }),
      roi: { x: 0, y: 0, width: 256, height: 256 },
      slideMpp: 1,
      runPatch: thresholdModel(0),
    });
    expect(custom.transparentLabel).toBe(2);
  });

  it('marks class 0 detections distinctly from empty space', async () => {
    const res = await runTileInference({
      loader: fakeLoader(1000, 1000),
      manifest: manifest({
        patch: [100, 100],
        stride: [100, 100],
        output: { type: 'detection', labels: { 0: 'lymphocyte', 1: 'mitosis' } },
      }),
      roi: { x: 0, y: 0, width: 100, height: 100 },
      slideMpp: 1,
      runPatch: async () => ({ data: new Float32Array([10, 20, 0.9, 0]), dims: [1, 1, 4] }),
    });
    expect(res.transparentLabel).toBe(255);
    expect(res.buffer[20 * res.resultWidth + 10]).toBe(0);
    expect(res.buffer[0]).toBe(255);
  });

  it('refuses results larger than the buffer limit with an actionable message', async () => {
    await expect(
      runTileInference({
        loader: fakeLoader(10, 10),
        manifest: manifest({ mpp: 0.25 }),
        roi: { x: 0, y: 0, width: 100_000, height: 100_000 },
        slideMpp: 0.25,
        runPatch: thresholdModel(0),
      })
    ).rejects.toThrow(/visible region/);
  });
});

describe('preprocessPatch', () => {
  it('applies channel order and ImageNet normalisation per source channel', () => {
    const rgba = new Uint8ClampedArray([255, 0, 0, 255]);
    const mean: [number, number, number] = [0.5, 0.4, 0.3];
    const std: [number, number, number] = [0.25, 0.2, 0.1];
    const rgb = preprocessPatch(rgba, 1, 1, {
      channelOrder: 'rgb',
      normalization: { type: 'imagenet', mean, std },
    });
    expect(Array.from(rgb)).toEqual([2, -2, -3].map((v) => expect.closeTo(v)));
    const bgr = preprocessPatch(rgba, 1, 1, {
      channelOrder: 'bgr',
      normalization: { type: 'imagenet', mean, std },
    });
    expect(Array.from(bgr)).toEqual([-3, -2, 2].map((v) => expect.closeTo(v)));
  });
});

describe('softmaxArgmax', () => {
  it('returns the winning class probability', () => {
    expect(softmaxArgmax(new Float32Array([2, 2]))).toEqual({ label: 0, score: 0.5 });
  });
});
