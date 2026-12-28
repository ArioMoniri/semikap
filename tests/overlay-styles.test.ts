/**
 * Overlay colours and dash patterns (#258, slice V1). The reference and each
 * product must stay apart for viewers with red-green colour blindness: the
 * viewer review's acceptance is a ΔE of at least 20 between every two layer
 * colours under simulated deuteranopia and protanopia, with pairwise
 * different dash patterns, so colour is never the only cue.
 *
 * External reference: colorspacious 1.1.2 (Python), which implements the
 * Machado, Oliveira and Fernandes 2009 model:
 *   cspace_convert(rgb, {"name": "sRGB1+CVD", "cvd_type": "deuteranomaly", "severity": 100}, "CIELab")
 * The values below were printed by it for these colours (rounded to 3 places).
 */
import { describe, expect, it } from 'vitest';
import { deltaE, labOf, type Vision } from '../src/lib/overlays/cvd';
import { MIN_CVD_DELTA_E, PRODUCT_STYLES, REFERENCE_STYLE, overlayLayers } from '../src/lib/overlays/styles';
import type { Finding } from '../src/lib/geometry/types';

const COLORSPACIOUS: Record<string, Record<Vision, [number, number, number]>> = {
  '#F0E442': { normal: [89.112, -13.322, 75.454], deuteranopia: [89.968, -7.239, 72.442], protanopia: [87.588, -6.974, 82.945] },
  '#7FB2FF': { normal: [71.941, 3.95, -43.278], deuteranopia: [70.264, 8.797, -45.0], protanopia: [74.57, 7.036, -40.868] },
  '#E0703A': { normal: [59.653, 39.97, 48.85], deuteranopia: [63.119, -5.259, 51.577], protanopia: [53.615, -4.038, 42.541] },
  '#CC79A7': { normal: [61.046, 38.538, -10.609], deuteranopia: [63.055, 1.102, -6.975], protanopia: [57.885, 2.635, -17.069] },
  '#FF0000': { normal: [53.231, 80.114, 67.22], deuteranopia: [59.666, -6.0, 70.57], protanopia: [40.243, -4.013, 51.382] },
};

const LAYERS = [REFERENCE_STYLE, ...PRODUCT_STYLES];
const CVD: Vision[] = ['deuteranopia', 'protanopia'];

describe('colour-blind simulation', () => {
  for (const [hex, byVision] of Object.entries(COLORSPACIOUS)) {
    for (const [vision, lab] of Object.entries(byVision) as [Vision, [number, number, number]][]) {
      it(`${hex} as seen with ${vision} matches colorspacious`, () => {
        const got = labOf(hex, vision);
        for (let i = 0; i < 3; i++) expect(got[i]).toBeCloseTo(lab[i]!, 2);
      });
    }
  }

  it('reproduces the viewer review figure for the old red and green brush labels (ΔE 12.7 under deuteranopia)', () => {
    expect(deltaE('#ef4444', '#22c55e', 'deuteranopia')).toBeCloseTo(12.7, 1);
  });
});

describe('overlay styles', () => {
  it('keeps the reference and Product 1 apart under deuteranopia by at least the review value', () => {
    const d = deltaE(REFERENCE_STYLE.color, PRODUCT_STYLES[0]!.color, 'deuteranopia');
    // From the colorspacious values above: ‖(89.968, -7.239, 72.442) − (70.264, 8.797, -45.0)‖.
    expect(d).toBeCloseTo(120.2, 1);
    expect(d).toBeGreaterThanOrEqual(MIN_CVD_DELTA_E);
    expect(MIN_CVD_DELTA_E).toBe(20);
  });

  it('keeps every two layers at least ΔE 20 apart under deuteranopia and protanopia', () => {
    for (const vision of CVD) {
      for (let i = 0; i < LAYERS.length; i++) {
        for (let j = i + 1; j < LAYERS.length; j++) {
          expect(deltaE(LAYERS[i]!.color, LAYERS[j]!.color, vision), `${vision}: layer ${i} vs ${j}`).toBeGreaterThanOrEqual(MIN_CVD_DELTA_E);
        }
      }
    }
  });

  it('gives every layer its own dash pattern, with the reference solid', () => {
    expect(REFERENCE_STYLE.lineDash).toBe('');
    expect(new Set(LAYERS.map((s) => s.lineDash)).size).toBe(LAYERS.length);
    for (const s of PRODUCT_STYLES) expect(s.lineDash).toMatch(/^\d+(,\d+)+$/);
  });

  it('never uses the red and green pair', () => {
    for (const s of LAYERS) expect(['#ef4444', '#22c55e', '#ff0000', '#00ff00']).not.toContain(s.color.toLowerCase());
  });
});

describe('overlay layers', () => {
  const f = (product: string): Finding => ({
    id: `${product}:0`,
    image: { kind: 'dicom-instance', sopInstanceUid: '1.2.3' },
    shape: { kind: 'box2d', x0: 1, y0: 2, x1: 3, y1: 4 },
    product,
    version: '1',
    source: { format: 'coco', fileSha256: 'a'.repeat(64), index: 0 },
  });

  it('names products by their place only, never by their own name', () => {
    const layers = overlayLayers([f('reference')], [[f('Vendor A 2.1')], [f('Vendor B')]]);
    expect(layers.map((l) => l.name)).toEqual(['Reference', 'Product 1', 'Product 2']);
    expect(layers.map((l) => l.key)).toEqual(['reference', 'product-1', 'product-2']);
    expect(JSON.stringify(layers.map(({ key, name, style }) => ({ key, name, style })))).not.toMatch(/Vendor/);
    expect(layers[1]!.style).toBe(PRODUCT_STYLES[0]);
  });

  it('refuses more products than it has styles for', () => {
    expect(() => overlayLayers([], [[], [], [], []])).toThrow('At most 3 products can be shown at once; 4 were given.');
  });
});
