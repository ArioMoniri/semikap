/**
 * Review's column layout: side panel, viewer, Details. The rule is that the
 * image always has room (issues #139 and #158): with a study open the
 * viewer's image area is at least 55 % of the Review width and never under
 * MIN_IMAGE, whatever the user opens and whatever the viewer shows beside
 * the image (its segmentation panel opens with a model result).
 *
 * Pure functions, so the rule is unit-tested (tests/review-layout.test.ts)
 * and e2e/viewer-layout-matrix.spec.ts and e2e/review-scaling.spec.ts
 * measure the same numbers on screen.
 */
import { PANEL_MAX, PANEL_MIN } from '../../components/shell/usePanelWidth';

/** The workspace rail (w-16). */
export const RAIL_WIDTH = 64;
/** The Details panel (w-80). */
export const DETAILS_WIDTH = 320;
/** The image area a study is guaranteed, at the least. */
export const MIN_IMAGE = 480;
/** The share of the Review width the image keeps. */
const IMAGE_SHARE = 0.55;
/**
 * What the viewer draws beside the image when both of its own panels are
 * collapsed: two 33 px strips and two 4 px handles, rounded up.
 */
export const VIEWER_CHROME = 80;
/** The narrowest viewer column that still shows MIN_IMAGE of image. */
export const MIN_VIEWER = MIN_IMAGE + VIEWER_CHROME;
/** The docked side panel's resize handle. */
const HANDLE = 1;
/** As a drawer the side panel leaves this much of the viewer to click on. */
const DRAWER_GUTTER = 56;

/** The least image area for a Review area `width` px wide. */
export function minImage(width: number): number {
  return Math.max(MIN_IMAGE, Math.ceil(IMAGE_SHARE * width));
}

export interface ReviewLayout {
  /**
   * Too narrow to dock a panel beside the viewer: in Radiology the side panel
   * and Details open over it, one at a time, with a scrim.
   */
  drawer: boolean;
  /** The side panel opens over the viewer (in a drawer window, or where docking it would squeeze the image). */
  panelDrawer: boolean;
  /** Details opens over the viewer (likewise). */
  detailsDrawer: boolean;
  /** Side panel and Details can be open together. */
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
 * whether Details takes its column; `chrome` is what the viewer draws
 * beside the image (VIEWER_CHROME with its own panels collapsed, more with
 * its segmentation panel open).
 *
 * - Where Details cannot dock beside a viewer with its panels collapsed
 *   (a window of about 950 px) both panels are drawers.
 * - Otherwise, the side panel gives way first: it is drawn narrower than
 *   chosen when the image would drop under its least width.
 * - When even a 260 px side panel does not fit beside Details, they do not
 *   fit together (`fitsBoth` false) and the shell keeps one open.
 * - With the viewer's own panels open, Details that would squeeze the image
 *   opens over the viewer instead (and may then be open with a docked side
 *   panel); a side panel that would, too (one at a time, as drawers).
 */
export function reviewLayout(
  width: number,
  panelWidth: number,
  detailsOpen: boolean,
  chrome: number = VIEWER_CHROME
): ReviewLayout {
  const image = minImage(width);
  const drawer = width < image + VIEWER_CHROME + DETAILS_WIDTH;
  const need = image + Math.max(chrome, VIEWER_CHROME);
  const panelDrawer = drawer || width - HANDLE - PANEL_MIN < need;
  const detailsDrawer = drawer || width - DETAILS_WIDTH < need;
  const fitsBoth =
    !panelDrawer && (detailsDrawer || width - DETAILS_WIDTH - need - HANDLE >= PANEL_MIN);
  const room =
    width - need - HANDLE - (detailsOpen && fitsBoth && !detailsDrawer ? DETAILS_WIDTH : 0);
  const maxPanelWidth = clamp(room, PANEL_MIN, PANEL_MAX);
  return {
    drawer,
    panelDrawer,
    detailsDrawer,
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
export function viewerWidth(
  width: number,
  layout: ReviewLayout,
  panelOpen: boolean,
  detailsOpen: boolean
): number {
  return (
    width -
    (panelOpen && !layout.panelDrawer ? layout.panelWidth + HANDLE : 0) -
    (detailsOpen && !layout.detailsDrawer ? DETAILS_WIDTH : 0)
  );
}

/** What the shell says (a polite live region) when it closes a panel to keep the image wide enough. */
export const LAYOUT_NOTES = {
  panelClosedForDetails:
    'Side panel closed to make room for Details. Review in the rail opens it again.',
  detailsClosedForPanel:
    'Details closed to make room for the side panel. The Details button opens it again.',
  panelClosedForStudy:
    'Study opened. Side panel closed to show it. Review in the rail opens it again.',
  panelClosedForWindow:
    'Window narrowed. Side panel closed to show the study. Review in the rail opens it again.',
  detailsClosedForWindow:
    'Window narrowed. Details closed to show the study. The Details button opens it again.',
  panelClosedForImage:
    'Side panel closed to keep the image wide enough. Review in the rail opens it again.',
  detailsClosedForImage:
    'Details closed to keep the image wide enough. The Details button opens it again.',
  bothClosedForImage:
    "Side panel and Details closed to keep the image wide enough. Each one's own button opens it again.",
  bothClosedForWindow:
    "Window narrowed. Side panel and Details closed to show the study. Each one's own button opens it again.",
} as const;
