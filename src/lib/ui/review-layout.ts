/**
 * Review's column layout: side panel, viewer, Details. The rule is that the
 * image always has room (issue #139, L-02): with a study open the viewer's
 * image area is never under MIN_IMAGE wide, whatever the user opens.
 *
 * Pure functions, so the rule is unit-tested (tests/review-layout.test.ts)
 * and e2e/viewer-layout-matrix.spec.ts measures the same numbers on screen.
 */
import { PANEL_MAX, PANEL_MIN } from '../../components/shell/usePanelWidth';

/** The workspace rail (w-16). */
export const RAIL_WIDTH = 64;
/** The Details panel (w-80). */
export const DETAILS_WIDTH = 320;
/** The image area a study is guaranteed. */
export const MIN_IMAGE = 480;
/**
 * What the viewer draws beside the image when both of its own panels are
 * collapsed: two 33 px strips and two 4 px handles, rounded up.
 */
const VIEWER_CHROME = 80;
/** The narrowest viewer column that still shows MIN_IMAGE of image. */
export const MIN_VIEWER = MIN_IMAGE + VIEWER_CHROME;
/** The docked side panel's resize handle. */
const HANDLE = 1;
/** As a drawer the side panel leaves this much of the viewer to click on. */
const DRAWER_GUTTER = 56;

export interface ReviewLayout {
  /**
   * Too narrow to dock a panel beside the viewer: in Radiology the side panel
   * and Details open over it, one at a time, with a scrim.
   */
  drawer: boolean;
  /** Side panel and Details fit beside the viewer together. */
  fitsBoth: boolean;
  /** The width a docked side panel is drawn at. */
  panelWidth: number;
  /** The widest a docked side panel can be dragged here. */
  maxPanelWidth: number;
  /** The width the side panel has as a drawer. */
  drawerWidth: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * The layout for a Review area `width` px wide (the window less the rail).
 * `panelWidth` is the width the user chose (260 to 480); `detailsOpen` says
 * whether Details takes its column.
 *
 * - Under MIN_VIEWER + DETAILS_WIDTH (880 px, a window of about 940) Details
 *   cannot dock without squeezing the image, so both panels become drawers.
 * - Docked, the side panel gives way first: it is drawn narrower than chosen
 *   when the viewer would otherwise drop under MIN_VIEWER.
 * - When even a 260 px side panel does not fit beside Details, they do not
 *   fit together (`fitsBoth` false) and the shell keeps one open.
 */
export function reviewLayout(width: number, panelWidth: number, detailsOpen: boolean): ReviewLayout {
  const drawer = width < MIN_VIEWER + DETAILS_WIDTH;
  const fitsBoth = width - DETAILS_WIDTH - MIN_VIEWER - HANDLE >= PANEL_MIN;
  const room = width - MIN_VIEWER - HANDLE - (detailsOpen && fitsBoth ? DETAILS_WIDTH : 0);
  const maxPanelWidth = clamp(room, PANEL_MIN, PANEL_MAX);
  return {
    drawer,
    fitsBoth,
    panelWidth: clamp(panelWidth, PANEL_MIN, maxPanelWidth),
    maxPanelWidth,
    drawerWidth: clamp(panelWidth, PANEL_MIN, clamp(width - DRAWER_GUTTER, PANEL_MIN, PANEL_MAX)),
  };
}

/**
 * The width left for the viewer with these panels open (docked panels take
 * their column and a 1 px resize handle; drawers take none).
 */
export function viewerWidth(width: number, layout: ReviewLayout, panelOpen: boolean, detailsOpen: boolean): number {
  if (layout.drawer) return width;
  return width - (panelOpen ? layout.panelWidth + HANDLE : 0) - (detailsOpen ? DETAILS_WIDTH : 0);
}

/** What the shell says (a polite live region) when it closes a panel to keep the image wide enough. */
export const LAYOUT_NOTES = {
  panelClosedForDetails: 'Side panel closed to make room for Details. Review in the rail opens it again.',
  detailsClosedForPanel: 'Details closed to make room for the side panel. The Details button opens it again.',
  panelClosedForStudy: 'Study opened. Side panel closed to show it. Review in the rail opens it again.',
  panelClosedForWindow: 'Window narrowed. Side panel closed to show the study. Review in the rail opens it again.',
  detailsClosedForWindow: 'Window narrowed. Details closed to show the study. The Details button opens it again.',
  bothClosedForWindow: 'Window narrowed. Side panel and Details closed to show the study. Each one\'s own button opens it again.',
} as const;
