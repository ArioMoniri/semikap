/**
 * The magnifier lens (#368): a round lens over the slide that shows the
 * tissue under the pointer at 2, 4 or 8 times the view's zoom, read from the
 * slide's own pixels (the level that has them), turned and mirrored as the
 * view is.
 *
 * {@link lensPlan} says which level-0 rectangle to read, at what size, and
 * the transform that draws it into the lens so that the lens centre is the
 * level-0 point under the pointer, and a step across the slide goes the same
 * way on screen in the lens as in the view, `factor` times as far.
 *
 * Pure: no DOM.
 */
import { applyAffine, invertAffine, type Affine } from './view-transform';

/** Lens magnifications over the view's zoom. */
export const LENS_FACTORS = [2, 4, 8] as const;
export type LensFactor = (typeof LENS_FACTORS)[number];

/**
 * The key that switches the lens on the focused slide. Not L: that is the
 * Freehand mark tool (#287 PV3). tests/pathology-lens.test.ts checks that no
 * two slide keys are the same.
 */
export const LENS_KEY = 'z';

/** Lens radius, CSS pixels. */
export const LENS_RADIUS = 110;

export interface LensPlan {
  /** Level-0 rectangle to read: whole pixels, a pixel wider than the lens on each side. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Size to read it at: never more pixels than level 0 has. */
  targetWidth: number;
  targetHeight: number;
  /** Image pixel (of the read region) → lens CSS pixel, the lens's top-left corner at (0, 0). */
  draw: Affine;
}

/** CSS pixels per level-0 pixel of a view transform. */
const scaleOf = (m: Affine) => Math.hypot(m.a, m.b);

/**
 * What to read and how to draw it, for a view transform `m` (level-0 → CSS
 * px), the level-0 point under the pointer, the magnification, the lens
 * radius (CSS px) and the device pixel ratio.
 */
export function lensPlan(m: Affine, at: { x: number; y: number }, factor: number, radius = LENS_RADIUS, dpr = 1): LensPlan {
  const s = scaleOf(m);
  if (!(s > 0) || !(factor > 0) || !(radius > 0)) throw new Error('The lens needs a view, a magnification and a size.');
  // Level-0 pixels from the lens centre to its edge.
  const half = radius / (s * factor);
  const x0 = Math.floor(at.x - half) - 1;
  const y0 = Math.floor(at.y - half) - 1;
  const width = Math.ceil(at.x + half) + 1 - x0;
  const height = Math.ceil(at.y + half) + 1 - y0;
  // The lens shows `width` level-0 pixels across width · s · factor CSS px.
  const across = (n: number) => Math.max(1, Math.min(n, Math.ceil(n * s * factor * dpr)));
  const targetWidth = across(width);
  const targetHeight = across(height);
  // The view's turn and mirror, without its scale: level-0 step → screen step.
  const u = { a: m.a / s, b: m.b / s, c: m.c / s, d: m.d / s };
  const k = s * factor;
  const kx = width / targetWidth;
  const ky = height / targetHeight;
  // q = radius + k · U · (p − at), p = (x0 + i · kx, y0 + j · ky).
  const ox = x0 - at.x;
  const oy = y0 - at.y;
  const draw: Affine = {
    a: k * u.a * kx,
    b: k * u.b * kx,
    c: k * u.c * ky,
    d: k * u.d * ky,
    e: radius + k * (u.a * ox + u.c * oy),
    f: radius + k * (u.b * ox + u.d * oy),
  };
  return { x: x0, y: y0, width, height, targetWidth, targetHeight, draw };
}

/** The level-0 point a lens CSS pixel shows: the inverse of the plan's drawing. */
export function lensToLevel0(p: LensPlan, q: { x: number; y: number }): { x: number; y: number } {
  const [i, j] = applyAffine(invertAffine(p.draw), q.x, q.y);
  return { x: p.x + i * (p.width / p.targetWidth), y: p.y + j * (p.height / p.targetHeight) };
}
