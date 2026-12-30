// One view transform for every pathology layer (#287 PV1).
//
// Level-0 slide pixels go to viewer-element CSS pixels through one affine
// map, built from the view's zoom and pan, a quarter turn and an optional
// left-right mirror. The tiles, the model mask (outlines, boxes, heatmaps),
// SAM, the brush, the ruler and the cursor readout all use this map or its
// exact inverse, so they stay on the same tissue in every orientation.
//
// OpenSeadragon turns its view about the viewport centre and then mirrors
// the drawn canvas about the canvas centre. `viewTransform` composes the same
// steps, in the same order, with exact quarter-turn sines and cosines.

export type QuarterTurn = 0 | 90 | 180 | 270;

/**
 * How the slide is shown: mirrored left to right first (if `mirrored`), then
 * turned `rotation` degrees clockwise on screen.
 */
export interface Orientation {
  rotation: QuarterTurn;
  mirrored: boolean;
  /**
   * Wording only: the mirror was the last step taken. A mirrored, turned view
   * is the same pixels whichever came first (mirror-then-turn r is
   * turn-(−r)-then-mirror); the label says it in the order the person acted.
   * The transform and the readout read `rotation` and `mirrored` alone.
   */
  mirroredLast?: boolean;
}

/**
 * TAMIAS's own turn and mirror keys, on the focused slide: ] turns clockwise,
 * [ anticlockwise, M mirrors. OpenSeadragon's own R, F, J and K stay off
 * (#281); Ctrl/Cmd+K and ? stay the shell's.
 */
export const ORIENTATION_KEYS = { turnRight: ']', turnLeft: '[', mirror: 'm' } as const;

export const UPRIGHT: Orientation = { rotation: 0, mirrored: false };

export const ORIENTATIONS: readonly Orientation[] = ([0, 90, 180, 270] as const).flatMap((rotation) => [
  { rotation, mirrored: false },
  { rotation, mirrored: true },
]);

/**
 * A 2-D affine map in canvas `setTransform(a, b, c, d, e, f)` order:
 * x' = a·x + c·y + e, y' = b·x + d·y + f.
 */
export interface Affine {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

/** The view before any turn or mirror, and where those happen. */
export interface ViewGeometry {
  /** CSS pixels per level-0 pixel. */
  scale: number;
  /** Where level-0 (0, 0) lands, unturned and unmirrored. */
  originX: number;
  originY: number;
  /** The point the view turns about (the viewport centre). */
  pivotX: number;
  pivotY: number;
  /** The vertical line the view mirrors about (the canvas centre). */
  mirrorX: number;
}

const COS: Record<QuarterTurn, number> = { 0: 1, 90: 0, 180: -1, 270: 0 };
const SIN: Record<QuarterTurn, number> = { 0: 0, 90: 1, 180: 0, 270: -1 };

const quarter = (deg: number): QuarterTurn => ((((Math.round(deg / 90) * 90) % 360) + 360) % 360) as QuarterTurn;

/** The angle to give OpenSeadragon, which turns before it mirrors. */
export function osdRotation(o: Orientation): QuarterTurn {
  return o.mirrored ? quarter(-o.rotation) : o.rotation;
}

/** A quarter turn clockwise (1) or anticlockwise (-1) on screen. */
export function turn(o: Orientation, step: 1 | -1): Orientation {
  return { rotation: quarter(o.rotation + step * 90), mirrored: o.mirrored, mirroredLast: false };
}

/** Mirror the view left to right, as it is on screen now. */
export function mirror(o: Orientation): Orientation {
  return { rotation: quarter(-o.rotation), mirrored: !o.mirrored, mirroredLast: !o.mirrored };
}

/** A quarter turn clockwise on screen, in words with its direction. */
const turnWords = (r: QuarterTurn): string => (r === 90 ? '90° clockwise' : r === 180 ? '180°' : '90° anticlockwise');

/**
 * The view in words, in the order the steps were taken, with the direction
 * of the turn: "Upright", "Turned 90° clockwise", "Turned 90° clockwise, then
 * mirrored", "Mirrored, then turned 90° anticlockwise". Replaying the words
 * from upright gives exactly this view.
 */
export function orientationText(o: Orientation): string {
  if (!o.mirrored) return o.rotation === 0 ? 'Upright' : `Turned ${turnWords(o.rotation)}`;
  if (o.rotation === 0) return 'Mirrored';
  // Stored as mirror-then-turn r; mirrored last, that is turn −r then mirror.
  if (o.mirroredLast) return `Turned ${turnWords(quarter(-o.rotation))}, then mirrored`;
  return `Mirrored, then turned ${turnWords(o.rotation)}`;
}

/** Level-0 pixel → viewer-element CSS pixel. */
export function viewTransform(g: ViewGeometry, o: Orientation): Affine {
  // 1. Zoom and pan: p ↦ s·p + origin.
  // 2. Turn by OpenSeadragon's angle about the pivot.
  // 3. Mirror about x = mirrorX.
  const osd = osdRotation(o);
  const cos = COS[osd];
  const sin = SIN[osd];
  const s = g.scale;
  // Turn: q ↦ R(q − pivot) + pivot, applied to s·p + origin.
  const ox = g.originX - g.pivotX;
  const oy = g.originY - g.pivotY;
  const a = cos * s;
  const b = sin * s;
  const c = -sin * s;
  const d = cos * s;
  const e = cos * ox - sin * oy + g.pivotX;
  const f = sin * ox + cos * oy + g.pivotY;
  // Mirror: x ↦ 2·mirrorX − x.
  if (o.mirrored) return { a: -a, b, c: -c, d, e: 2 * g.mirrorX - e, f };
  return { a, b, c, d, e, f };
}

export function applyAffine(m: Affine, x: number, y: number): [number, number] {
  return [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f];
}

export function invertAffine(m: Affine): Affine {
  const det = m.a * m.d - m.b * m.c;
  if (det === 0 || !Number.isFinite(det)) throw new Error('The view cannot be inverted.');
  const a = m.d / det;
  const b = -m.b / det;
  const c = -m.c / det;
  const d = m.a / det;
  return { a, b, c, d, e: -(a * m.e + c * m.f), f: -(b * m.e + d * m.f) };
}

/** `p ∘ q`: the map that applies q, then p. */
export function composeAffine(p: Affine, q: Affine): Affine {
  return {
    a: p.a * q.a + p.c * q.b,
    b: p.b * q.a + p.d * q.b,
    c: p.a * q.c + p.c * q.d,
    d: p.b * q.c + p.d * q.d,
    e: p.a * q.e + p.c * q.f + p.e,
    f: p.b * q.e + p.d * q.f + p.f,
  };
}
