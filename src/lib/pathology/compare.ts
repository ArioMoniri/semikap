/**
 * Two panes side by side (#287 PV6): the slide, or another slide, in a
 * second viewer whose pan, zoom, turn and mirror follow the first.
 *
 * - Views are linked in µm when both slides have a resolution, else in
 *   level-0 pixels: the same tissue distance is the same screen distance in
 *   both panes, also when the slides were scanned at different resolutions
 *   or with pixels that are not square.
 * - The link is an offset and a zoom ratio, taken when sync is turned on.
 *   Opening the pane starts with none (the same place at the same scale);
 *   unsync, line the second slide up by hand, sync again, and the panes
 *   move together from there (serial sections).
 * - Either pane can lead. A pane is only moved when it is off its linked
 *   view by more than {@link NEAR_PX}, so the two never chase each other.
 *
 * Pure: no DOM.
 */
import type { SlideViewState } from './osd-viewer';

export interface PaneMpp {
  x: number;
  y: number;
}

/** pB = pA + (dx, dy) and sB = sA · k, in µm (or pixels) and CSS px per µm (or per pixel). */
export interface ViewLink {
  dx: number;
  dy: number;
  k: number;
}

export const NO_OFFSET: ViewLink = { dx: 0, dy: 0, k: 1 };

/** Off by less than this many level-0 pixels, and a scale within 1e-6: the same view. */
const NEAR_PX = 0.5;

/** The frame both panes are linked in: µm when both resolutions are known, else pixels. */
export function linkUnits(a: PaneMpp | null, b: PaneMpp | null): 'um' | 'px' {
  return a && b ? 'um' : 'px';
}

const unit = (m: PaneMpp | null, both: boolean): PaneMpp => (both && m ? m : { x: 1, y: 1 });

function physical(v: SlideViewState, m: PaneMpp): { x: number; y: number; s: number } {
  return { x: v.cx * m.x, y: v.cy * m.y, s: v.scale / m.x };
}

/** The link that keeps two views as they are now. */
export function linkOf(a: SlideViewState, b: SlideViewState, mppA: PaneMpp | null, mppB: PaneMpp | null): ViewLink {
  const both = linkUnits(mppA, mppB) === 'um';
  const pa = physical(a, unit(mppA, both));
  const pb = physical(b, unit(mppB, both));
  return { dx: pb.x - pa.x, dy: pb.y - pa.y, k: pb.s / pa.s };
}

/** Pane B's view for pane A's, under the link. */
export function follow(a: SlideViewState, link: ViewLink, mppA: PaneMpp | null, mppB: PaneMpp | null): SlideViewState {
  const both = linkUnits(mppA, mppB) === 'um';
  const ma = unit(mppA, both);
  const mb = unit(mppB, both);
  const pa = physical(a, ma);
  return { cx: (pa.x + link.dx) / mb.x, cy: (pa.y + link.dy) / mb.y, scale: pa.s * link.k * mb.x };
}

/** Pane A's view for pane B's: the inverse of {@link follow}. */
export function lead(b: SlideViewState, link: ViewLink, mppA: PaneMpp | null, mppB: PaneMpp | null): SlideViewState {
  const both = linkUnits(mppA, mppB) === 'um';
  const ma = unit(mppA, both);
  const mb = unit(mppB, both);
  const pb = physical(b, mb);
  return { cx: (pb.x - link.dx) / ma.x, cy: (pb.y - link.dy) / ma.y, scale: (pb.s / link.k) * ma.x };
}

/** Two views of one pane are the same, to within {@link NEAR_PX} and a scale ratio of 1e-6. */
export function sameView(p: SlideViewState, q: SlideViewState): boolean {
  return Math.abs(p.cx - q.cx) < NEAR_PX && Math.abs(p.cy - q.cy) < NEAR_PX && Math.abs(p.scale / q.scale - 1) < 1e-6;
}
