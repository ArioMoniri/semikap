/**
 * Compare view sync (#287 PV6): the second pane's view under a link, worked
 * by hand, for one slide, two slides at different resolutions, pixels that
 * are not square, an offset kept from unsync to sync, and without a
 * resolution.
 */
import { describe, expect, it } from 'vitest';
import { NO_OFFSET, follow, lead, linkOf, linkUnits, sameView } from '../src/lib/pathology/compare';

const A = { cx: 1280, cy: 512, scale: 0.5 };

describe('compare sync', () => {
  it('one slide: the same view', () => {
    const m = { x: 4, y: 4 };
    expect(follow(A, NO_OFFSET, m, m)).toEqual(A);
    expect(lead(A, NO_OFFSET, m, m)).toEqual(A);
  });

  it('two slides at 4 and 2 µm/px: the same tissue at the same screen size', () => {
    // A: 1280 px × 4 µm = 5120 µm across from the left; 0.5 CSS px per px = 0.125 CSS px per µm.
    const b = follow(A, NO_OFFSET, { x: 4, y: 4 }, { x: 2, y: 2 });
    expect(b).toEqual({ cx: 2560, cy: 1024, scale: 0.25 });
  });

  it('pixels that are not square: y by mppY, the scale along x', () => {
    // B is the same section stored at 4 × 8 µm/px (half as many rows).
    const b = follow(A, NO_OFFSET, { x: 4, y: 4 }, { x: 4, y: 8 });
    expect(b).toEqual({ cx: 1280, cy: 256, scale: 0.5 });
  });

  it('an offset and a zoom ratio taken at sync are kept, and lead is follow’s inverse', () => {
    const ma = { x: 0.25, y: 0.25 };
    const mb = { x: 0.5, y: 0.5 };
    const b = { cx: 900, cy: 300, scale: 0.4 };
    const link = linkOf(A, b, ma, mb);
    expect(follow(A, link, ma, mb).cx).toBeCloseTo(900, 9);
    expect(follow(A, link, ma, mb).scale).toBeCloseTo(0.4, 12);
    // A pans 100 px right (25 µm): B pans 25 µm = 50 px right.
    const moved = follow({ ...A, cx: A.cx + 100 }, link, ma, mb);
    expect(moved.cx).toBeCloseTo(950, 9);
    expect(moved.cy).toBeCloseTo(300, 9);
    // A zooms ×2: B zooms ×2.
    expect(follow({ ...A, scale: 1 }, link, ma, mb).scale).toBeCloseTo(0.8, 12);
    const back = lead(follow(A, link, ma, mb), link, ma, mb);
    expect(back.cx).toBeCloseTo(A.cx, 9);
    expect(back.cy).toBeCloseTo(A.cy, 9);
    expect(back.scale).toBeCloseTo(A.scale, 12);
  });

  it('without a resolution on either slide, linked in pixels', () => {
    expect(linkUnits({ x: 4, y: 4 }, null)).toBe('px');
    expect(follow(A, NO_OFFSET, { x: 4, y: 4 }, null)).toEqual(A);
  });

  it('views within half a pixel are the same, so panes never chase each other', () => {
    expect(sameView(A, { cx: 1280.3, cy: 511.8, scale: 0.5 })).toBe(true);
    expect(sameView(A, { cx: 1281, cy: 512, scale: 0.5 })).toBe(false);
    expect(sameView(A, { ...A, scale: 0.5001 })).toBe(false);
  });
});
