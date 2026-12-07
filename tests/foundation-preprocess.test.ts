/**
 * Image preprocessing for foundation-model inputs: windowing / min-max to 8-bit range,
 * channel conversion, bilinear resize (half-pixel centres), rescale + mean/std, layouts,
 * and the ImageSource helpers that feed slices and tiles to the runtime.
 */
import { describe, expect, it } from 'vitest';
import { batchTensor, clipTensor, imageToTensor, toRgb8 } from '../src/lib/foundation/preprocess';
import { arraySource, volumeSliceSource, type ImageItem } from '../src/lib/foundation/image-source';
import type { ImageInputSpec, ImageSequenceInputSpec } from '../src/lib/foundation/manifest';

const spec = (over: Partial<ImageInputSpec> = {}): ImageInputSpec => ({
  kind: 'image',
  name: 'pixel_values',
  size: [2, 2],
  channels: 3,
  rescale: 1 / 255,
  mean: [0, 0, 0],
  std: [1, 1, 1],
  layout: 'NCHW',
  ...over,
});

const rgb = (w: number, h: number, px: number[]): ImageItem => ({
  id: 'x',
  name: 'x.png',
  width: w,
  height: h,
  channels: 3,
  data: Uint8Array.from(px),
});

describe('imageToTensor', () => {
  it('RGB 8-bit, same size: rescale and normalise into NCHW planes', () => {
    const img = rgb(2, 1, [255, 0, 51, 0, 255, 102]);
    const t = imageToTensor(img, spec({ size: [1, 2], mean: [0.5, 0.5, 0.5], std: [0.5, 0.5, 0.5] }));
    // R plane, G plane, B plane
    expect(Array.from(t)).toEqual([1, -1, -1, 1, -0.6, -0.2].map((v) => expect.closeTo(v, 6)));
  });

  it('NHWC keeps pixels interleaved', () => {
    const img = rgb(2, 1, [255, 0, 51, 0, 255, 102]);
    const t = imageToTensor(img, spec({ size: [1, 2], layout: 'NHWC' }));
    expect(Array.from(t)).toEqual([1, 0, 0.2, 0, 1, 0.4].map((v) => expect.closeTo(v, 6)));
  });

  it('bilinear resize with half-pixel centres (2 → 4 along x)', () => {
    const img: ImageItem = { id: 'g', name: 'g', width: 2, height: 1, channels: 1, data: Uint8Array.from([0, 200]) };
    const t = imageToTensor(img, spec({ size: [1, 4], channels: 1, mean: [0], std: [1], rescale: 1 }));
    expect(Array.from(t)).toEqual([0, 50, 150, 200].map((v) => expect.closeTo(v, 6)));
  });

  it('grey slices are replicated to three channels', () => {
    const img: ImageItem = { id: 'g', name: 'g', width: 1, height: 1, channels: 1, data: Uint8Array.from([128]) };
    const t = imageToTensor(img, spec({ size: [1, 1], rescale: 1 }));
    expect(Array.from(t)).toEqual([128, 128, 128]);
  });

  it('RGB to one channel uses luminance', () => {
    const t = imageToTensor(rgb(1, 1, [255, 0, 0]), spec({ size: [1, 1], channels: 1, mean: [0], std: [1], rescale: 1 }));
    expect(t[0]).toBeCloseTo(0.299 * 255, 4); // float32 output
  });

  it('CT window maps HU to the 8-bit range before normalisation', () => {
    const img: ImageItem = {
      id: 'ct',
      name: 'ct',
      width: 3,
      height: 1,
      channels: 1,
      data: Int16Array.from([-1000, 40, 1000]),
      window: { level: 40, width: 400 },
    };
    const t = imageToTensor(img, spec({ size: [1, 3], channels: 1, mean: [0], std: [1], rescale: 1 / 255 }));
    expect(Array.from(t)).toEqual([0, 0.5, 1].map((v) => expect.closeTo(v, 6)));
  });

  it('scalar data without a window is min-max scaled', () => {
    const img: ImageItem = { id: 'mr', name: 'mr', width: 2, height: 1, channels: 1, data: Float32Array.from([10, 30]) };
    const t = imageToTensor(img, spec({ size: [1, 2], channels: 1, mean: [0], std: [1], rescale: 1 / 255 }));
    expect(Array.from(t)).toEqual([0, 1]);
  });

  it('rejects data of the wrong length', () => {
    expect(() => imageToTensor(rgb(2, 2, [1, 2, 3]), spec())).toThrow(/expected 12/);
  });
});

describe('batches and clips', () => {
  it('stacks images into [N, C, H, W]', () => {
    const a = rgb(1, 1, [255, 255, 255]);
    const b = rgb(1, 1, [0, 0, 0]);
    const t = batchTensor([a, b], spec({ size: [1, 1] }));
    expect(t.dims).toEqual([2, 3, 1, 1]);
    expect(Array.from(t.data)).toEqual([1, 1, 1, 0, 0, 0]);
  });

  it('stacks frames into [1, T, C, H, W] and checks tubelet alignment', () => {
    const s: ImageSequenceInputSpec = {
      kind: 'image-sequence',
      name: 'pixel_values_videos',
      size: [1, 1],
      channels: 3,
      rescale: 1 / 255,
      mean: [0, 0, 0],
      std: [1, 1, 1],
      layout: 'NTCHW',
      frames: 2,
      tubeletSize: 2,
    };
    const t = clipTensor([rgb(1, 1, [255, 0, 0]), rgb(1, 1, [0, 255, 0])], s);
    expect(t.dims).toEqual([1, 2, 3, 1, 1]);
    expect(Array.from(t.data)).toEqual([1, 0, 0, 0, 1, 0]);
    expect(() => clipTensor([rgb(1, 1, [0, 0, 0])], s)).toThrow(/tubelet/);
  });
});

describe('toRgb8', () => {
  it('replicates grey, applies the window and drops alpha', () => {
    const img: ImageItem = { id: 'ct', name: 'ct', width: 2, height: 1, channels: 1, data: Int16Array.from([-160, 240]) };
    expect(Array.from(toRgb8(img, { level: 40, width: 400 }))).toEqual([0, 0, 0, 255, 255, 255]);
    const rgba: ImageItem = { id: 'p', name: 'p', width: 1, height: 1, channels: 4, data: Uint8Array.from([1, 2, 3, 4]) };
    expect(Array.from(toRgb8(rgba))).toEqual([1, 2, 3]);
  });
});

describe('image sources', () => {
  it('array source serves items by index', async () => {
    const src = arraySource('Toy', [rgb(1, 1, [1, 2, 3])]);
    expect(src.count).toBe(1);
    expect((await src.get(0)).data[2]).toBe(3);
    await expect(src.get(1)).rejects.toThrow(/out of range/);
  });

  it('volume source returns axial slices with the window attached', async () => {
    // 2 × 2 × 2 volume, x fastest
    const vox = Int16Array.from([0, 1, 2, 3, 10, 11, 12, 13]);
    const src = volumeSliceSource({ label: 'CT', voxels: vox, dims: [2, 2, 2], window: { level: 0, width: 100 } });
    expect(src.count).toBe(2);
    const s1 = await src.get(1);
    expect(Array.from(s1.data)).toEqual([10, 11, 12, 13]);
    expect(s1).toMatchObject({ width: 2, height: 2, channels: 1, id: 'CT-z1', window: { level: 0, width: 100 } });
  });
});
