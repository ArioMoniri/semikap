/** @jsxRuntime automatic */
/** @jsxImportSource react */
/**
 * Heatmaps on the slide (#287, PV5): a perceptual colour map whose
 * lightness rises with the score (also under deuteranopia and protanopia),
 * a display-only threshold, the score under the cursor, and the colour bar.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { colourBarGradient, heatColour, heatmapToRgba, scoreAt, scoreText, thresholdByte } from '../src/lib/pathology/heatmap';
import { labOf, type Vision } from '../src/lib/overlays/cvd';
import { HeatmapColourBar } from '../src/components/pathology/HeatmapColourBar';

const hex = (c: readonly number[]) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;

describe('colour map', () => {
  it('runs from viridis dark purple at 0 to yellow at 1', () => {
    expect(hex(heatColour(0))).toBe('#440154');
    expect(hex(heatColour(1))).toBe('#fde725');
    expect(hex(heatColour(0.5))).toBe('#21918c');
    expect(heatColour(-1)).toEqual(heatColour(0));
    expect(heatColour(Number.NaN)).toEqual(heatColour(0));
  });

  for (const vision of ['normal', 'deuteranopia', 'protanopia'] as Vision[]) {
    it(`gets lighter with every step of the score (${vision})`, () => {
      let last = -Infinity;
      for (let s = 0; s <= 255; s += 5) {
        const L = labOf(hex(heatColour(s / 255)), vision)[0];
        expect(L, `score ${s}/255`).toBeGreaterThan(last);
        last = L;
      }
      // From about 16 to about 91 L*: the whole range reads, end to end.
      expect(labOf('#fde725', vision)[0] - labOf('#440154', vision)[0]).toBeGreaterThan(60);
    });
  }

  it('gives the colour bar the same stops, low to high', () => {
    const g = colourBarGradient();
    expect(g).toMatch(/^linear-gradient\(to right, rgb\(68 1 84\) 0\.0%, /);
    expect(g).toMatch(/rgb\(253 231 37\) 100\.0%\)$/);
    expect(g.match(/rgb\(/g)).toHaveLength(9);
  });
});

describe('heatmap pixels', () => {
  const buffer = new Uint8Array([0, 1, 127, 128, 255]);
  const alphaOf = (rgba: Uint8ClampedArray) => [...rgba].filter((_, i) => i % 4 === 3);

  it('paints each score in its colour; a score of 0 (nothing read there) stays clear', () => {
    const rgba = heatmapToRgba(buffer);
    expect(alphaOf(rgba)).toEqual([0, 200, 200, 200, 200]);
    expect([...rgba.subarray(16, 19)]).toEqual(heatColour(1));
    expect([...rgba.subarray(8, 11)]).toEqual(heatColour(127 / 255));
  });

  it('hides scores under the threshold, on screen only: the scores are not changed', () => {
    const copy = buffer.slice();
    expect(thresholdByte(0.5)).toBe(128);
    expect(alphaOf(heatmapToRgba(buffer, 0.5))).toEqual([0, 0, 0, 200, 200]);
    expect(alphaOf(heatmapToRgba(buffer, 1))).toEqual([0, 0, 0, 0, 200]);
    expect(buffer).toEqual(copy);
  });

  it('reads the score under a level-0 pixel from the run’s map, null outside it', () => {
    // A 4 × 2 map over level-0 x 100..500, y 50..250: 100 level-0 px per map pixel.
    const map = { buffer: new Uint8Array([0, 51, 102, 153, 204, 255, 0, 0]), resultWidth: 4, resultHeight: 2, roi: { x: 100, y: 50, width: 400, height: 200 } };
    expect(scoreAt(map, 100, 50)).toBe(0);
    expect(scoreAt(map, 250, 60)).toBeCloseTo(0.2, 9);
    expect(scoreAt(map, 499, 249)).toBe(0);
    expect(scoreAt(map, 150, 200)).toBeCloseTo(0.8, 9);
    expect(scoreAt(map, 99, 60)).toBeNull();
    expect(scoreAt(map, 500, 60)).toBeNull();
    expect(scoreText(0.734)).toBe('0.73');
  });
});

describe('colour bar', () => {
  it('names the score, its range and the threshold, and says it is display only', () => {
    const html = renderToStaticMarkup(<HeatmapColourBar label="tissue" threshold={0.25} onThreshold={() => undefined} />);
    expect(html).toContain('Score: tissue');
    expect(html).toMatch(/<input[^>]*id="pathology-heat-threshold"[^>]*>/);
    expect(html).toMatch(/aria-valuetext="0\.25"/);
    expect(html).toMatch(/<label for="pathology-heat-threshold">Show scores from<\/label>/);
    expect(html).toContain('Display only.');
    expect(html).not.toMatch(/×/);
  });
});
