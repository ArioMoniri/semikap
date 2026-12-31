/**
 * The magnifier lens (#368): which pixels it reads and how it draws them,
 * checked against the view transform at every quarter turn, mirrored and
 * not, with hand-worked numbers for the upright case.
 */
import { describe, expect, it } from 'vitest';
import { LENS_FACTORS, LENS_KEY, lensPlan, lensToLevel0 } from '../src/lib/pathology/lens';
import { COUNT_CLASSES, MARK_TOOLS } from '../src/lib/pathology/reviewer-marks';
import { ORIENTATIONS, ORIENTATION_KEYS, applyAffine, viewTransform } from '../src/lib/pathology/view-transform';

const view = (scale: number, o = ORIENTATIONS[0]!) =>
  viewTransform({ scale, originX: 40, originY: -12, pivotX: 450, pivotY: 320, mirrorX: 450 }, o);

describe('lensPlan', () => {
  it('reads the pixels under the lens and a pixel more, at 1:1 and 2× (worked by hand)', () => {
    // 1 CSS px per level-0 px, 2×, radius 110: the lens shows 55 level-0 px each side of (1000.5, 500.25).
    const p = lensPlan(view(1), { x: 1000.5, y: 500.25 }, 2, 110);
    expect([p.x, p.y]).toEqual([944, 444]);
    expect([p.width, p.height]).toEqual([1056 + 1 - 944, 556 + 1 - 444]);
    // Each level-0 pixel is 2 lens px: read at level 0, not more.
    expect([p.targetWidth, p.targetHeight]).toEqual([p.width, p.height]);
    expect(p.draw.a).toBeCloseTo(2, 12);
    expect(p.draw.d).toBeCloseTo(2, 12);
    // Image pixel 0 (level-0 944) is 56.5 level-0 px left of the centre: 113 lens px.
    expect(p.draw.e).toBeCloseTo(110 - 2 * 56.5, 12);
  });

  it('never asks for more pixels than level 0 has, and fewer when the lens shows less detail', () => {
    // Zoomed out: 0.1 CSS px per level-0 px, 2× → 0.2: a lens of 220 px shows 1100 level-0 px in 220 px.
    const p = lensPlan(view(0.1), { x: 5000, y: 3000 }, 2, 110);
    expect(p.width).toBeGreaterThan(1100);
    expect(p.targetWidth).toBe(Math.ceil(p.width * 0.2));
    // On a screen of 2 device px per CSS px, twice as many.
    expect(lensPlan(view(0.1), { x: 5000, y: 3000 }, 2, 110, 2).targetWidth).toBe(Math.ceil(p.width * 0.4));
  });

  for (const o of ORIENTATIONS) {
    for (const f of LENS_FACTORS) {
      it(`centres the pointer's point and moves as the view does, ${o.rotation}°${o.mirrored ? ' mirrored' : ''}, ${f}×`, () => {
        const m = view(0.73, o);
        const at = { x: 1234.6, y: 567.8 };
        const p = lensPlan(m, at, f, 110, 1.5);
        const c = lensToLevel0(p, { x: 110, y: 110 });
        expect(c.x).toBeCloseTo(at.x, 9);
        expect(c.y).toBeCloseTo(at.y, 9);
        // A step of 10 level-0 px goes the same way as in the view, f times as far.
        const [vx0, vy0] = applyAffine(m, at.x, at.y);
        const [vx1, vy1] = applyAffine(m, at.x + 10, at.y - 4);
        const i = (at.x + 10 - p.x) * (p.targetWidth / p.width);
        const j = (at.y - 4 - p.y) * (p.targetHeight / p.height);
        const [lx, ly] = applyAffine(p.draw, i, j);
        expect(lx - 110).toBeCloseTo(f * (vx1 - vx0), 9);
        expect(ly - 110).toBeCloseTo(f * (vy1 - vy0), 9);
        // The read covers the whole lens: its four edge midpoints are inside the region.
        for (const q of [
          { x: 0, y: 110 },
          { x: 220, y: 110 },
          { x: 110, y: 0 },
          { x: 110, y: 220 },
        ]) {
          const l0 = lensToLevel0(p, q);
          expect(l0.x).toBeGreaterThanOrEqual(p.x);
          expect(l0.x).toBeLessThanOrEqual(p.x + p.width);
          expect(l0.y).toBeGreaterThanOrEqual(p.y);
          expect(l0.y).toBeLessThanOrEqual(p.y + p.height);
        }
      });
    }
  }

  it('refuses a view with no scale', () => {
    expect(() => lensPlan({ a: 0, b: 0, c: 0, d: 0, e: 0, f: 0 }, { x: 0, y: 0 }, 2)).toThrow('The lens needs a view');
  });
});

describe('the slide keys', () => {
  it('give every slide shortcut its own key: the lens (Z), Freehand (L), the other mark tools, the turns and mirror, and the viewer\'s own keys', () => {
    const keys = [
      LENS_KEY,
      // Count cells is C, the Counted class's key, as the mark bar reads it.
      ...MARK_TOOLS.filter((t) => t.tool !== 'point').map((t) => t.key),
      ...COUNT_CLASSES.map((c) => c.shortcut),
      ORIENTATION_KEYS.turnLeft,
      ORIENTATION_KEYS.turnRight,
      ORIENTATION_KEYS.mirror,
      // OpenSeadragon's own: pan, zoom and fit; R, F, J and K stay off and reserved.
      'w', 'a', 's', 'd', '+', '-', '=', '0', 'r', 'f', 'j', 'k',
    ].map((k) => k.toLowerCase());
    expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([]);
    expect(LENS_KEY).toBe('z');
  });
});
