import { describe, expect, it } from 'vitest';
import {
  DETAILS_WIDTH,
  LAYOUT_NOTES,
  MIN_IMAGE,
  MIN_VIEWER,
  RAIL_WIDTH,
  VIEWER_CHROME,
  minImage,
  reviewLayout,
  viewerWidth,
} from '../src/lib/ui/review-layout';
import { PANEL_DEFAULT, PANEL_MAX, PANEL_MIN } from '../src/components/shell/usePanelWidth';

/** The window sizes of the first-use test (issue #139): five windows at 100, 125 and 150 % zoom, in CSS px. */
const WINDOWS = [1024, 1280, 1366, 1440, 1920];
const ZOOMS = [1, 1.25, 1.5];
const CSS_WIDTHS = WINDOWS.flatMap((w) => ZOOMS.map((z) => Math.round(w / z)));

/**
 * The state the shell settles in after the user asks for `panel` and
 * `details`: where both do not fit, the one opened last stays (AppShell).
 */
function settle(
  width: number,
  chosen: number,
  panel: boolean,
  details: boolean,
  last: 'panel' | 'details',
  chrome = VIEWER_CHROME
) {
  const fits = reviewLayout(width, chosen, details, chrome).fitsBoth;
  if (panel && details && !fits) {
    if (last === 'details') panel = false;
    else details = false;
  }
  const layout = reviewLayout(width, chosen, details, chrome);
  return { layout, panel, details, viewer: viewerWidth(width, layout, panel, details) };
}

describe('Review layout: the image always has room (#139, L-02, #158)', () => {
  it('keeps the viewer at least MIN_VIEWER wide at every window of the matrix, whatever is open', () => {
    expect(MIN_VIEWER).toBeGreaterThanOrEqual(MIN_IMAGE + 74);
    for (const css of CSS_WIDTHS) {
      const width = css - RAIL_WIDTH;
      for (const chosen of [PANEL_MIN, PANEL_DEFAULT, PANEL_MAX]) {
        for (const panel of [false, true]) {
          for (const details of [false, true]) {
            for (const last of ['panel', 'details'] as const) {
              const s = settle(width, chosen, panel, details, last);
              expect(
                s.viewer,
                `${css} px, panel ${chosen}, ${panel ? 'panel' : ''} ${details ? 'details' : ''}`
              ).toBeGreaterThanOrEqual(MIN_VIEWER);
            }
          }
        }
      }
    }
  });

  it('docks both panels where they fit, and draws the side panel as chosen', () => {
    const l = reviewLayout(1920 - RAIL_WIDTH, PANEL_DEFAULT, true);
    expect(l).toMatchObject({
      drawer: false,
      panelDrawer: false,
      detailsDrawer: false,
      fitsBoth: true,
      panelWidth: PANEL_DEFAULT,
    });
    expect(viewerWidth(1920 - RAIL_WIDTH, l, true, true)).toBe(
      1920 - RAIL_WIDTH - PANEL_DEFAULT - 1 - DETAILS_WIDTH
    );
  });

  it('narrows a wide side panel before anything is closed', () => {
    // 1920 px window: 434 px is left for the side panel beside Details.
    const withDetails = reviewLayout(1920 - RAIL_WIDTH, PANEL_MAX, true);
    expect(withDetails).toMatchObject({
      drawer: false,
      fitsBoth: true,
      panelWidth: 434,
      maxPanelWidth: 434,
    });
    // Details closed again: the chosen width is back.
    expect(reviewLayout(1920 - RAIL_WIDTH, PANEL_MAX, false).panelWidth).toBe(PANEL_MAX);
  });

  it('says the two do not fit together when even the narrowest side panel would squeeze the image', () => {
    for (const css of [1024, 1093, 1152, 1280, 1440]) {
      const l = reviewLayout(css - RAIL_WIDTH, PANEL_DEFAULT, true);
      expect(l.drawer, `${css}`).toBe(false);
      expect(l.fitsBoth, `${css}`).toBe(false);
    }
    expect(reviewLayout(1533 - RAIL_WIDTH, PANEL_MIN, true).fitsBoth).toBe(true);
    expect(reviewLayout(1532 - RAIL_WIDTH, PANEL_MIN, true).fitsBoth).toBe(false);
  });

  it('turns the panels into drawers below about 950 px of window', () => {
    for (const css of [683, 819, 853, 911, 952])
      expect(reviewLayout(css - RAIL_WIDTH, PANEL_DEFAULT, false).drawer, `${css}`).toBe(true);
    for (const css of [960, 1024, 1280])
      expect(reviewLayout(css - RAIL_WIDTH, PANEL_DEFAULT, false).drawer, `${css}`).toBe(false);
    // A drawer takes no room from the viewer and leaves some of it to click on.
    const width = 683 - RAIL_WIDTH;
    const l = reviewLayout(width, PANEL_MAX, false);
    expect(viewerWidth(width, l, true, true)).toBe(width);
    expect(l.drawerWidth).toBeLessThanOrEqual(width - 56);
    expect(l.drawerWidth).toBeGreaterThanOrEqual(PANEL_MIN);
  });

  it("keeps 55 % of the Review width for the image, and never under 480 px, also with the viewer's segmentation panel open (#158)", () => {
    const sizes = [911, 960, 1152, 1280, 1366, 1440, 1536, 1920];
    // Collapsed panels, then the segmentation panel open (280 px and its handle beside the 33 px strip).
    for (const chrome of [VIEWER_CHROME, 321]) {
      for (const css of sizes) {
        const width = css - RAIL_WIDTH;
        const least = Math.max(480, Math.ceil(0.55 * width));
        expect(minImage(width)).toBe(least);
        for (const chosen of [PANEL_MIN, PANEL_DEFAULT, PANEL_MAX]) {
          for (const panel of [false, true]) {
            for (const details of [false, true]) {
              for (const last of ['panel', 'details'] as const) {
                const s = settle(width, chosen, panel, details, last, chrome);
                const where = `${css} px, chrome ${chrome}, panel ${chosen}, ${panel ? 'panel' : ''} ${details ? 'details' : ''}`;
                expect(s.viewer - chrome, where).toBeGreaterThanOrEqual(least);
                // What does not fit beside the image opens over it.
                if (s.panel && !s.layout.panelDrawer && s.details && !s.layout.detailsDrawer)
                  expect(s.layout.fitsBoth, where).toBe(true);
              }
            }
          }
        }
      }
    }
    // 1440 px with a result: the side panel still docks, Details opens over the viewer, and both may be open.
    expect(reviewLayout(1440 - RAIL_WIDTH, PANEL_DEFAULT, true, 321)).toMatchObject({
      panelDrawer: false,
      detailsDrawer: true,
      fitsBoth: true,
    });
    // 1152 px (1440 at 125 %) with a result: both open over the viewer, one at a time.
    expect(reviewLayout(1152 - RAIL_WIDTH, PANEL_DEFAULT, true, 321)).toMatchObject({
      drawer: false,
      panelDrawer: true,
      detailsDrawer: true,
      fitsBoth: false,
    });
    // Without one, nothing changes there: the side panel docks.
    expect(reviewLayout(1152 - RAIL_WIDTH, PANEL_DEFAULT, false)).toMatchObject({
      panelDrawer: false,
      detailsDrawer: false,
    });
  });

  it('never draws the side panel outside 260 to 480 px', () => {
    for (const css of [320, ...CSS_WIDTHS, 3840]) {
      for (const chosen of [PANEL_MIN, PANEL_DEFAULT, PANEL_MAX]) {
        for (const details of [false, true]) {
          const l = reviewLayout(css - RAIL_WIDTH, chosen, details);
          expect(l.panelWidth).toBeGreaterThanOrEqual(PANEL_MIN);
          expect(l.panelWidth).toBeLessThanOrEqual(PANEL_MAX);
          expect(l.panelWidth).toBeLessThanOrEqual(l.maxPanelWidth);
          expect(l.drawerWidth).toBeGreaterThanOrEqual(PANEL_MIN);
          expect(l.drawerWidth).toBeLessThanOrEqual(PANEL_MAX);
        }
      }
    }
  });

  it('announces each change in one short sentence that says how to undo it', () => {
    for (const note of Object.values(LAYOUT_NOTES)) {
      expect(note.length).toBeLessThanOrEqual(120);
      expect(note).toMatch(/opens it again\.$/);
    }
  });
});
