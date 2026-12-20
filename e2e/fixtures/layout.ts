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

/**
 * A timeline of the Review layout, for a test to print when it fails
 * (#222): every frame the page draws, what changed in the window width,
 * whether Details and the side panel are on screen, the shell's note
 * `note` (shown, and which one: a note said again is a new element), and
 * the viewer's segmentation panel (its width and the inline min-width OHIF
 * gives it). Details hidden then shown again is a close and a reopen by the
 * shell; a note that goes about 10 s after it came went by its own timer,
 * one that goes with Details coming back was dismissed by the shell.
 * `stop()` ends the sampling once the part watched is over.
 */
export async function recordLayout(page: Page, note: string): Promise<{ dump(): Promise<string>; stop(): Promise<void> }> {
  await page.evaluate((said) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const t0 = performance.now();
    const log: string[] = (w.__layoutLog = []);
    w.__layoutStop = false;
    const ids = new WeakMap<Element, number>();
    let nextId = 1;
    let last = '';
    const shown = (sel: string) => Array.from(document.querySelectorAll(sel)).some((el) => el.getBoundingClientRect().width > 2);
    const sample = () => {
      let noteState = 'none';
      for (const el of Array.from(document.querySelectorAll('body *'))) {
        if (el.children.length || el.textContent !== said) continue;
        const width = el.getBoundingClientRect().width;
        if (width < 2) continue;
        if (!ids.has(el)) ids.set(el, nextId++);
        noteState = `#${ids.get(el)}`;
      }
      let panel = 'none';
      try {
        const doc = (document.querySelector('iframe[title="OHIF viewer"]') as HTMLIFrameElement | null)?.contentDocument;
        const right = doc?.querySelector<HTMLElement>('[data-panel-id="viewerLayoutResizableRightPanel"]');
        if (right) panel = `${Math.round(right.getBoundingClientRect().width)}px min-width=${right.style.minWidth || '-'}`;
      } catch {
        panel = 'unreadable';
      }
      const frameWidth = Math.round((document.querySelector('iframe[title="OHIF viewer"]') as HTMLElement | null)?.getBoundingClientRect().width ?? 0);
      const state = [
        `window=${window.innerWidth}`,
        `details=${shown('aside[aria-label="Details"]') ? 'open' : 'closed'}`,
        `sidePanel=${shown('aside[aria-label="Radiology panel"]') ? 'open' : 'closed'}`,
        `note=${noteState}`,
        `frame=${frameWidth}`,
        `viewerPanel=${panel}`,
      ].join(' ');
      if (state !== last) {
        log.push(`${Math.round(performance.now() - t0)} ms ${state}`);
        last = state;
      }
      if (!w.__layoutStop && log.length < 5000) requestAnimationFrame(sample);
    };
    sample();
  }, note);
  return {
    dump: () =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      page.evaluate(() => ((window as any).__layoutLog as string[] | undefined)?.join('\n') ?? '(no timeline)').catch(() => '(page closed)'),
    stop: () =>
      page
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .evaluate(() => void ((window as any).__layoutStop = true))
        .catch(() => undefined),
  };
}
