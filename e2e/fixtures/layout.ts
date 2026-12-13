import { expect, type Frame, type Page } from '@playwright/test';

/** Helpers for the Review layout specs (issue #139). */

/** Widths, in CSS px, of the three columns of the viewer inside its frame, and of the frame. */
export interface ViewerPanels {
  /** The viewer's own Studies panel (collapsed to a strip). */
  left: number;
  /** The image area. */
  image: number;
  /** The viewer's own segmentation panel. */
  right: number;
  frame: number;
}

export async function viewerPanels(frame: Frame): Promise<ViewerPanels> {
  return frame.evaluate(() => {
    const w = (id: string) => {
      const el = document.querySelector(`[data-panel-id="${id}"]`);
      return el ? Math.round(el.getBoundingClientRect().width * 10) / 10 : -1;
    };
    return {
      left: w('viewerLayoutResizableLeftPanel'),
      image: w('viewerLayoutResizableViewportGridPanel'),
      right: w('viewerLayoutResizableRightPanel'),
      frame: window.innerWidth,
    };
  });
}

/** The viewer's columns once they have stopped changing (two equal readings 250 ms apart). */
export async function settledPanels(frame: Frame): Promise<ViewerPanels> {
  let last = await viewerPanels(frame);
  await expect
    .poll(
      async () => {
        await frame.page().waitForTimeout(250);
        const now = await viewerPanels(frame);
        const same = JSON.stringify(now) === JSON.stringify(last);
        last = now;
        return same;
      },
      { timeout: 20_000 }
    )
    .toBe(true);
  return last;
}

export const radiologyMain = (page: Page) => page.locator('main[data-view="radiology"]');

/** Whether the Radiology workspace is the view on screen. */
export async function radiologyShown(page: Page): Promise<boolean> {
  return radiologyMain(page).evaluate((m) => getComputedStyle(m).visibility === 'visible' && m.getAttribute('aria-hidden') !== 'true');
}
