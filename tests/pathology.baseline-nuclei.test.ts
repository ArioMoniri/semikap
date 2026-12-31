/**
 * Colour deconvolution, the nuclei baseline and per-cell IHC bins (#C2).
 *
 * - Deconvolution recovers a known stain amount from the colour it makes.
 * - On two crops of LyNSeC 1 (CC BY 4.0, tests/fixtures/pathology-lynsec/):
 *   real IHC with every nucleus outlined and called positive or negative.
 * - With LYNSEC_DIR set (scripts/fetch_lynsec_ihc.py downloads the set at
 *   test time), the whole held-out half: the odd-numbered images. The
 *   settings were chosen on the even-numbered half. LyNSeC gives no case of
 *   each image, so the halves may share cases.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { deconvolve, HDAB, HE, od, stainImage } from '../src/lib/pathology/baseline/deconvolution';
import { binOf, cellsOverlay, NUCLEI_DEFAULTS, segmentNuclei } from '../src/lib/pathology/baseline/nuclei';
import { emptyTally, readPatch, scorePatch, summary, type LynsecMeta } from './helpers/lynsec';

const FIX = 'tests/fixtures/pathology-lynsec';

describe('colour deconvolution', () => {
  it('recovers the amount of haematoxylin and DAB that made a colour', () => {
    // A pixel of 0.6 haematoxylin and 0.3 DAB: OD = 0.6·h + 0.3·d per channel.
    const [h, d] = HDAB.vectors;
    const px = [0, 1, 2].map((c) => Math.round(255 * 10 ** -(0.6 * h[c]! + 0.3 * d[c]!)));
    const r = deconvolve(Uint8ClampedArray.from([...px, 255]), 1, 1, HDAB);
    expect(r.stains[0][0]).toBeCloseTo(0.6, 1);
    expect(r.stains[1][0]).toBeCloseTo(0.3, 1);
    expect(Math.abs(r.stains[2][0]!)).toBeLessThan(0.02);
    // Glass is no stain.
    const g = deconvolve(Uint8ClampedArray.from([255, 255, 255, 255]), 1, 1, HE);
    expect(g.stains.map((s) => s[0])).toEqual([0, 0, 0]);
    expect(od(255)).toBe(-0);
    // A stain image is that stain alone: drawn back, it deconvolves to the same amount.
    const img = stainImage(r, HDAB, 0);
    expect(deconvolve(img, 1, 1, HDAB).stains[0][0]).toBeCloseTo(r.stains[0][0]!, 1);
  });

  it('bins by the thresholds, the edge counting as the higher bin', () => {
    const t = [0.2, 0.4, 0.6] as const;
    expect([0, 0.19, 0.2, 0.39, 0.4, 0.6, 2].map((v) => binOf(v, t))).toEqual([0, 0, 1, 1, 2, 3, 3]);
  });
});

describe('nuclei and IHC bins on LyNSeC crops (CC BY 4.0)', () => {
  const meta = JSON.parse(readFileSync(`${FIX}/meta.json`, 'utf8')) as LynsecMeta[];

  it('finds most nuclei and calls them positive or negative as annotated', () => {
    const t = emptyTally();
    for (const m of meta) {
      const r = scorePatch(readPatch(FIX, m), { ...NUCLEI_DEFAULTS }, t);
      // Every cell is counted or excluded with a reason, and has a bin when counted.
      for (const c of r.cells) expect(c.excluded === null ? c.bin !== null : c.bin === null).toBe(true);
      expect(cellsOverlay(r).length).toBe(r.width * r.height * 4);
    }
    const s = summary(t);
    expect(s.f1).toBeGreaterThan(0.55);
    expect(s.sensitivity).toBeGreaterThan(0.8);
    expect(s.specificity).toBeGreaterThan(0.8);
    // The low and the high crop keep their order, within 15 points of the reference index.
    expect(t.index[0]!.got).toBeLessThan(t.index[1]!.got);
    for (const x of t.index) expect(Math.abs(x.got - x.ref)).toBeLessThan(0.15);
  }, 60_000);

  it('reads the membrane ring for membrane markers', () => {
    const p = readPatch(FIX, meta[1]!);
    const nuc = segmentNuclei({ rgba: p.rgba, width: p.width, height: p.height, mppX: 0.25, mppY: 0.25 });
    const mem = segmentNuclei({ rgba: p.rgba, width: p.width, height: p.height, mppX: 0.25, mppY: 0.25 }, { ...NUCLEI_DEFAULTS, compartment: 'membrane' });
    expect(mem.cells.map((c) => c.id)).toEqual(nuc.cells.map((c) => c.id));
    expect(mem.cells.some((c) => c.dabRing > 0 && c.ringComplete > 0)).toBe(true);
  }, 60_000);

  it('gives H&E no DAB', () => {
    const p = readPatch(FIX, meta[0]!);
    const r = segmentNuclei({ rgba: p.rgba, width: p.width, height: p.height, mppX: 0.25, mppY: 0.25 }, { ...NUCLEI_DEFAULTS, stain: 'he' });
    expect(r.cells.length).toBeGreaterThan(0);
    expect(r.cells.every((c) => c.dabNucleus === 0 && (c.bin === 0 || c.bin === null))).toBe(true);
  }, 60_000);
});

const DIR = process.env.LYNSEC_DIR;
describe.skipIf(!DIR)('the held-out half of LyNSeC 1 (LYNSEC_DIR)', () => {
  it('scores the odd-numbered images', () => {
    const meta = (JSON.parse(readFileSync(`${DIR}/meta.json`, 'utf8')) as LynsecMeta[]).filter((m) => m.id % 2 === 1);
    const t = emptyTally();
    for (const m of meta) scorePatch(readPatch(DIR!, m), { ...NUCLEI_DEFAULTS }, t);
    const s = summary(t);
    console.log(JSON.stringify(s, (_, v) => (typeof v === 'number' ? Number(v.toFixed(4)) : v)));
    expect(s.images).toBe(189);
    expect(s.f1).toBeGreaterThan(0.6);
    expect(s.sensitivity).toBeGreaterThan(0.85);
    expect(s.specificity).toBeGreaterThan(0.9);
    expect(s.indexMae).toBeLessThan(0.1);
  }, 600_000);
});
