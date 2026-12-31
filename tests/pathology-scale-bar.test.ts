/**
 * Scale and figures (#287, PV4): µm per screen pixel from the view
 * transform (turned, mirrored, non-square pixels), the scale bar's round
 * length, zoom presets in µm per screen pixel with no "×", and the figure
 * band's rows. The "1:1" tool's new name is checked in
 * e2e/pathology-viewer-keys.spec.ts and e2e/pathology-scale.spec.ts ("Slide pixels").
 */
import { describe, expect, it } from 'vitest';
import { bandHeight, BAND_ROW } from '../src/lib/pathology/figure';
import { chooseScaleBar, lengthLabel, presetAt, screenUmPerPx, zoomPresets, zoomText, ZOOM_PRESETS_UM } from '../src/lib/pathology/scale-bar';
import { viewTransform, type Affine } from '../src/lib/pathology/view-transform';

const scaled = (s: number): Affine => ({ a: s, b: 0, c: 0, d: s, e: 10, f: 20 });

describe('µm per screen pixel', () => {
  it('is the slide µm per pixel divided by the screen pixels per slide pixel', () => {
    expect(screenUmPerPx(scaled(0.5), 4, 4)).toBeCloseTo(8, 12);
    expect(screenUmPerPx(scaled(2), 0.25, 0.25)).toBeCloseTo(0.125, 12);
  });

  it('follows the slide axis under the screen x axis: turned, a non-square pixel reads its y size', () => {
    const g = { scale: 0.35, originX: 12, originY: 40, pivotX: 400, pivotY: 300, mirrorX: 400 };
    const up = viewTransform(g, { rotation: 0, mirrored: false });
    const turned = viewTransform(g, { rotation: 90, mirrored: false });
    const mirrored = viewTransform(g, { rotation: 0, mirrored: true });
    expect(screenUmPerPx(up, 4, 8)).toBeCloseTo(4 / 0.35, 9);
    const u0 = screenUmPerPx(up, 4, 8)!;
    expect(u0).toBeGreaterThan(0);
    expect(screenUmPerPx(turned, 4, 8)! / u0).toBeCloseTo(2, 9);
    expect(screenUmPerPx(mirrored, 4, 8)).toBeCloseTo(u0, 9);
  });

  it('is null without a resolution', () => {
    expect(screenUmPerPx(scaled(1), null, null)).toBeNull();
    expect(screenUmPerPx(scaled(1), 0, 4)).toBeNull();
  });
});

describe('scale bar', () => {
  it('takes the longest of 1, 2 and 5 × 10ⁿ µm that fits, and its length on screen', () => {
    expect(chooseScaleBar(4, 160)).toEqual({ um: 500, px: 125, label: '500 µm' });
    expect(chooseScaleBar(0.25, 160)).toEqual({ um: 20, px: 80, label: '20 µm' });
    expect(chooseScaleBar(30, 120)).toMatchObject({ um: 2000, label: '2 mm' });
    expect(chooseScaleBar(30, 120)!.px).toBeCloseTo(66.667, 3);
    expect(chooseScaleBar(10, 100)).toEqual({ um: 1000, px: 100, label: '1 mm' });
    expect(chooseScaleBar(null)).toBeNull();
    for (const u of [0.031, 0.5, 1.7, 3.3, 11.4, 77]) {
      const b = chooseScaleBar(u, 120)!;
      expect(b.px).toBeLessThanOrEqual(120 + 1e-9);
      // Never less than 40 % of the room: the next round length would not fit.
      expect(b.px).toBeGreaterThan(120 * 0.4);
    }
  });

  it('says lengths in µm under 1 mm and in mm from there', () => {
    expect(lengthLabel(50)).toBe('50 µm');
    expect(lengthLabel(2500)).toBe('2.5 mm');
  });
});

describe('zoom presets', () => {
  it('are in µm per screen pixel, coarse to fine, no finer than 8 screen pixels per slide pixel', () => {
    expect(ZOOM_PRESETS_UM).toEqual([16, 8, 4, 2, 1, 0.5, 0.25]);
    expect(zoomPresets(4, 16)).toEqual([16, 8, 4, 2, 1, 0.5]);
    expect(zoomPresets(0.25, 16)).toEqual([16, 8, 4, 2, 1, 0.5, 0.25]);
    expect(zoomPresets(0.25, 4)).toEqual([4, 2, 1, 0.5, 0.25]);
    expect(zoomPresets(0, 16)).toEqual([]);
  });

  it('read as µm with no "×", and a zoom near a preset is on it', () => {
    expect(zoomPresets(0.25, 16).map(zoomText)).toEqual(['16 µm', '8 µm', '4 µm', '2 µm', '1 µm', '0.5 µm', '0.25 µm']);
    expect(zoomText(2.3711)).toBe('2.37 µm');
    expect(zoomText(11.4)).toBe('11 µm');
    expect(zoomPresets(0.25, 16).map(zoomText).join(' ')).not.toMatch(/×/);
    expect(presetAt(2.01, [4, 2, 1])).toBe(2);
    expect(presetAt(2.1, [4, 2, 1])).toBeNull();
  });
});

describe('figure band', () => {
  const bar = { um: 500, px: 125, label: '500 µm' };
  it('has a row for the scale bar and key when there is either, then the caption', () => {
    expect(bandHeight({ bar: null, keys: [], caption: 'Shown as stored.' }, 1)).toBe(BAND_ROW);
    expect(bandHeight({ bar, keys: [], caption: 'Shown as stored.' }, 1)).toBe(2 * BAND_ROW);
    expect(bandHeight({ bar: null, keys: [{ name: 'Reference' }], caption: null }, 2)).toBe(2 * BAND_ROW);
    expect(bandHeight({ bar: null, keys: [], caption: null }, 1)).toBe(0);
  });
});
