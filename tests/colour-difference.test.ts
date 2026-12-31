/**
 * CIEDE2000 and sRGB → CIELAB (e2e/fixtures/colour-difference.ts), which the
 * viewer self-test uses to compare the slide view with an independent
 * decoder. Against the published test pairs of Sharma, Wu and Dalal (2005),
 * table 1, and hand-worked sRGB values.
 */
import { describe, expect, it } from 'vitest';
import { blockMeans, deltaE00, deltaE00Pixels, sharpness, srgbToLab, summarise } from '../e2e/fixtures/colour-difference';

describe('CIEDE2000', () => {
  // [pair, Lab 1, Lab 2, ΔE00] from the paper's table 1.
  const PAIRS: [number, [number, number, number], [number, number, number], number][] = [
    [1, [50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
    [2, [50, 3.1571, -77.2803], [50, 0, -82.7485], 2.8615],
    [3, [50, 2.8361, -74.02], [50, 0, -82.7485], 3.4412],
    [7, [50, 0, 0], [50, -1, 2], 2.3669],
    [8, [50, -1, 2], [50, 0, 0], 2.3669],
    [9, [50, 2.49, -0.001], [50, -2.49, 0.0009], 7.1792],
    [10, [50, 2.49, -0.001], [50, -2.49, 0.001], 7.1792],
    [11, [50, 2.49, -0.001], [50, -2.49, 0.0011], 7.2195],
    [12, [50, 2.49, -0.001], [50, -2.49, 0.0012], 7.2195],
    [13, [50, -0.001, 2.49], [50, 0.0009, -2.49], 4.8045],
    [17, [50, 2.5, 0], [73, 25, -18], 27.1492],
    [18, [50, 2.5, 0], [61, -5, 29], 22.8977],
    [19, [50, 2.5, 0], [56, -27, -3], 31.903],
    [20, [50, 2.5, 0], [58, 24, 15], 19.4535],
    [25, [60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
    [26, [63.0109, -31.0961, -5.8663], [62.8187, -29.7946, -4.0864], 1.263],
    [33, [2.0776, 0.0795, -1.135], [0.9033, -0.0636, -0.5514], 0.9082],
  ];
  it.each(PAIRS)('pair %i', (_, a, b, want) => {
    expect(deltaE00(a, b)).toBeCloseTo(want, 4);
    // Symmetric.
    expect(deltaE00(b, a)).toBeCloseTo(want, 4);
  });

  it('is 0 for one colour', () => {
    expect(deltaE00([41.2, 12.5, -7], [41.2, 12.5, -7])).toBe(0);
  });
});

describe('srgbToLab', () => {
  it('maps white, black and mid-grey to their D65 values', () => {
    const white = srgbToLab(255, 255, 255);
    expect(white[0]).toBeCloseTo(100, 2);
    expect(Math.abs(white[1])).toBeLessThan(0.02);
    expect(Math.abs(white[2])).toBeLessThan(0.02);
    expect(srgbToLab(0, 0, 0)).toEqual([0, 0, 0]);
    // sRGB 119 is about 50 % lightness.
    expect(srgbToLab(119, 119, 119)[0]).toBeCloseTo(50.0, 0);
  });

  it('gives sRGB red its CIELAB value', () => {
    const [L, a, b] = srgbToLab(255, 0, 0);
    expect(L).toBeCloseTo(53.24, 1);
    expect(a).toBeCloseTo(80.09, 1);
    expect(b).toBeCloseTo(67.2, 1);
  });
});

describe('deltaE00Pixels and summarise', () => {
  it('compares RGBA with RGB pixel by pixel, and summarises', () => {
    const rgba = Uint8Array.from([10, 20, 30, 255, 200, 100, 50, 255]);
    const rgb = Uint8Array.from([10, 20, 30, 201, 100, 50]);
    const d = deltaE00Pixels(rgba, 4, rgb, 3);
    expect(d[0]).toBe(0);
    expect(d[1]).toBeGreaterThan(0);
    expect(d[1]).toBeLessThan(1);
    const s = summarise(d);
    expect(s.mean).toBeCloseTo(d[1]! / 2, 10);
    expect(s.max).toBe(d[1]);
    expect(() => deltaE00Pixels(rgba, 4, rgb.subarray(0, 3), 3)).toThrow('The images differ in size');
  });
});

describe('blockMeans and sharpness', () => {
  it('averages each square, leaving out the part block at the edge', () => {
    // 3 × 2 RGB: blocks of 2 → one block (columns 0-1), the third column left out.
    const px = Uint8Array.from([0, 0, 0, 10, 20, 30, 99, 99, 99, 20, 40, 60, 30, 60, 90, 99, 99, 99]);
    expect(Array.from(blockMeans(px, 3, 3, 2, 2))).toEqual([15, 30, 45]);
  });

  it('is 0 for a flat image and the step for alternate columns', () => {
    expect(sharpness(new Uint8Array(4 * 4 * 4).fill(128), 4, 4, 4)).toBe(0);
    const stripes = Uint8Array.from({ length: 4 * 3 }, (_, i) => (Math.floor(i / 3) % 2 ? 100 : 0));
    expect(sharpness(stripes, 3, 4, 1)).toBeCloseTo(100, 6);
  });
});
