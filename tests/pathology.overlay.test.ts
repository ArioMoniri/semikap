import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LABEL_PALETTE,
  isHexColor,
  labelBufferToRgba,
  parseHex,
  resolveLabelColors,
} from '../src/lib/pathology/overlay';

describe('pathology overlay colours', () => {
  it('fills in a palette colour for labels the manifest leaves uncoloured', () => {
    const colors = resolveLabelColors({
      type: 'segmentation',
      labels: { 0: 'background', 1: 'tumour', 2: 'stroma' },
      colors: { 2: '#123456' },
    });
    expect(colors).toEqual({ 1: DEFAULT_LABEL_PALETTE[0], 2: '#123456' });
  });

  it('uses the manifest colour for heatmaps', () => {
    expect(resolveLabelColors({ type: 'heatmap', label: 'tumour', color: '#00ff00' })).toEqual({
      1: '#00ff00',
    });
  });

  it('paints labels with alpha and leaves the transparent label clear', () => {
    const rgba = labelBufferToRgba(
      new Uint8Array([0, 1, 2]),
      { 1: '#ff0000', 2: '#0000ff' },
      'labels',
      200,
      0
    );
    expect(Array.from(rgba)).toEqual([0, 0, 0, 0, 255, 0, 0, 200, 0, 0, 255, 200]);
  });

  it('paints label 0 when no label is transparent (classification)', () => {
    const rgba = labelBufferToRgba(new Uint8Array([0, 1]), { 0: '#00ff00' }, 'labels', 200, null);
    expect(Array.from(rgba.subarray(0, 4))).toEqual([0, 255, 0, 200]);
    expect(rgba[7]).toBe(200);
  });

  it('colours every classification label, including 0', () => {
    const colors = resolveLabelColors({
      type: 'classification',
      labels: { 0: 'normal', 1: 'tumour' },
    });
    expect(Object.keys(colors).sort()).toEqual(['0', '1']);
    expect(colors[0]).not.toBe(colors[1]);
  });

  it('skips only the transparent label when resolving colours', () => {
    const colors = resolveLabelColors({
      type: 'segmentation',
      labels: { 0: 'a', 1: 'b', 2: 'c' },
      transparentLabel: 2,
    });
    expect(Object.keys(colors).sort()).toEqual(['0', '1']);
  });

  it('uses the score as alpha for heatmaps', () => {
    const rgba = labelBufferToRgba(new Uint8Array([0, 128]), { 1: '#00ff00' }, 'heatmap');
    expect(Array.from(rgba)).toEqual([0, 255, 0, 0, 0, 255, 0, 128]);
  });

  it('parses #rrggbb and rejects anything else', () => {
    expect(parseHex('#22c55e')).toEqual([0x22, 0xc5, 0x5e]);
    expect(() => parseHex('green')).toThrow();
    expect(() => parseHex('22c55e')).toThrow();
    expect(isHexColor('#22c55e')).toBe(true);
    expect(isHexColor('22c55e')).toBe(false);
  });
});
