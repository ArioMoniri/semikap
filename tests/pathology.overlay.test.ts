import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LABEL_PALETTE,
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

  it('paints labels with alpha and leaves background transparent', () => {
    const rgba = labelBufferToRgba(
      new Uint8Array([0, 1, 2]),
      { 1: '#ff0000', 2: '#0000ff' },
      'labels'
    );
    expect(Array.from(rgba)).toEqual([0, 0, 0, 0, 255, 0, 0, 200, 0, 0, 255, 200]);
  });

  it('uses the score as alpha for heatmaps', () => {
    const rgba = labelBufferToRgba(new Uint8Array([0, 128]), { 1: '#00ff00' }, 'heatmap');
    expect(Array.from(rgba)).toEqual([0, 255, 0, 0, 0, 255, 0, 128]);
  });

  it('parses #rrggbb and rejects anything else', () => {
    expect(parseHex('#22c55e')).toEqual([0x22, 0xc5, 0x5e]);
    expect(() => parseHex('green')).toThrow();
  });
});
