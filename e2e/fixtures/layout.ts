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
 * (#222): what changed in the window width, whether Details and the side
 * panel are on screen, the shell's note `note`, and the viewer's
 * segmentation panel (its width and the inline min-width OHIF gives it).
 * Details hidden then shown again is a close and a reopen by the shell; a
 * note that goes about 10 s after it came went by its own timer, one that
 * goes with Details coming back was dismissed by the shell.
 *
 * `note` lists every element `getByText(note, { exact: true })` would
 * match, not only leaf ones: its id (a note said again is a new element),
 * tag, role, data-testid, the closest element with a data-testid, and its
 * width. Elements the note's text is added to or removed from are logged at
 * once (a mutation observer), not only at the next frame. A heartbeat
 * every 500 ms shows the sampler is still running, long tasks show a busy
 * page, and an error in a sample is logged instead of stopping it.
 * `stop()` ends the sampling once the part watched is over.
 */
export async function recordLayout(page: Page, note: string): Promise<{ dump(): Promise<string>; stop(): Promise<void> }> {
  await page.evaluate((said) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const t0 = performance.now();
    const log: string[] = (w.__layoutLog = []);
    w.__layoutStop = false;
    const at = () => `${Math.round(performance.now() - t0)} ms`;
    const push = (line: string) => {
      if (log.length < 5000) log.push(`${at()} ${line}`);
    };
    const ids = new WeakMap<Element, number>();
    let nextId = 1;
    let last = '';
    let lastLogged = performance.now();
    const norm = (t: string | null) => (t ?? '').replace(/\s+/g, ' ').trim();
    const shown = (sel: string) => Array.from(document.querySelectorAll(sel)).some((el) => el.getBoundingClientRect().width > 2);
    // What getByText(said, { exact: true }) matches: an element whose text is the sentence and none of whose children's is.
    const matches = () =>
      Array.from(document.querySelectorAll('body *')).filter(
        (el) => norm(el.textContent) === said && !Array.from(el.children).some((c) => norm(c.textContent) === said)
      );
    const describe = (el: Element) => {
      if (!ids.has(el)) ids.set(el, nextId++);
      const testid = el.getAttribute('data-testid');
      const role = el.getAttribute('role');
      const near = el.parentElement?.closest('[data-testid]')?.getAttribute('data-testid');
      return `#${ids.get(el)}<${el.tagName.toLowerCase()}${role ? ` role=${role}` : ''}${testid ? ` testid=${testid}` : ''}${near ? ` in=${near}` : ''} w=${Math.round(el.getBoundingClientRect().width)}>`;
    };
    const sample = () => {
      try {
        const found = matches();
        const noteState = found.length ? found.map(describe).join(',') : 'none';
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
          push(state);
          last = state;
          lastLogged = performance.now();
        } else if (performance.now() - lastLogged >= 500) {
          push('heartbeat (no change)');
          lastLogged = performance.now();
        }
      } catch (e) {
        push(`sample failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (!w.__layoutStop) requestAnimationFrame(sample);
    };
    // The note's text put on or taken off the page, as it happens.
    const observer = new MutationObserver((records) => {
      for (const r of records) {
        for (const [kind, nodes] of [
          ['added', r.addedNodes],
          ['removed', r.removedNodes],
        ] as const) {
          for (const n of Array.from(nodes)) if (norm(n.textContent).includes(said)) push(`note text ${kind} (${n.nodeName.toLowerCase()} in ${(r.target as Element).nodeName?.toLowerCase()})`);
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    let longTasks: PerformanceObserver | null = null;
    try {
      longTasks = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) push(`long task ${Math.round(e.duration)} ms`);
      });
      longTasks.observe({ type: 'longtask' });
    } catch {
      // Not every browser reports long tasks.
    }
    w.__layoutStopAll = () => {
      w.__layoutStop = true;
      observer.disconnect();
      longTasks?.disconnect();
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
        .evaluate(() => (window as any).__layoutStopAll?.())
        .catch(() => undefined),
  };
}

/** Page ms since {@link noteOnScreen}'s `start()`; null: not yet. */
export interface NoteTimes {
  /** The panel the shell closed is on screen again. */
  back: number | null;
  /** The note is off the screen. */
  gone: number | null;
  /** The note is on the screen again after it went. */
  again: number | null;
}

/**
 * Where the shell's note is on screen, read in the page in one go (#222).
 *
 * `width()` is the widest element `getByText(note, { exact: true })` would
 * match (0: none). Listing the matches and then measuring each one is two
 * steps: a note dismissed in between leaves a measure that waits for an
 * element that is gone, until the test's own timeout.
 *
 * `start()` begins a clock in the page; `times()` then says, in page ms
 * since `start()`, when the panel matched by `panel` was first on screen
 * again (`back`), when the note was first off it (`gone`) and when it was
 * first on it again after that (`again`), or null. They are read where the
 * reader sees them, as the page draws or changes: on a busy machine (CI)
 * the test's own calls to the page come late, but these times do not.
 * `stop()` ends the clock.
 */
export async function noteOnScreen(
  page: Page,
  note: string,
  panel: string
): Promise<{ width(): Promise<number>; start(): Promise<void>; times(): Promise<NoteTimes>; stop(): Promise<void> }> {
  await page.evaluate(
    ({ said, panel }) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      const norm = (t: string | null) => (t ?? '').replace(/\s+/g, ' ').trim();
      const widest = () => {
        let max = 0;
        for (const el of Array.from(document.querySelectorAll('body *'))) {
          if (norm(el.textContent) !== said || Array.from(el.children).some((c) => norm(c.textContent) === said)) continue;
          max = Math.max(max, el.getBoundingClientRect().width);
        }
        return max;
      };
      const panelShown = () => Array.from(document.querySelectorAll(panel)).some((el) => el.getBoundingClientRect().width > 2);
      const clock = { t0: 0, back: null as number | null, gone: null as number | null, again: null as number | null, on: false };
      const look = () => {
        if (!clock.on) return;
        const now = performance.now() - clock.t0;
        if (clock.back === null && panelShown()) clock.back = now;
        const shown = widest() >= 2;
        if (clock.gone === null && !shown) clock.gone = now;
        else if (clock.gone !== null && clock.again === null && shown) clock.again = now;
      };
      const frame = () => {
        look();
        if (clock.on) requestAnimationFrame(frame);
      };
      const observer = new MutationObserver(look);
      w.__noteOnScreen = {
        width: widest,
        start: () => {
          Object.assign(clock, { t0: performance.now(), back: null, gone: null, again: null, on: true });
          observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
          requestAnimationFrame(frame);
        },
        times: () => ({ back: clock.back, gone: clock.gone, again: clock.again }),
        stop: () => {
          clock.on = false;
          observer.disconnect();
        },
      };
    },
    { said: note, panel }
  );
  return {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    width: () => page.evaluate(() => (window as any).__noteOnScreen.width() as number),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    start: () => page.evaluate(() => (window as any).__noteOnScreen.start()),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    times: () => page.evaluate(() => (window as any).__noteOnScreen.times() as NoteTimes),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    stop: () => page.evaluate(() => (window as any).__noteOnScreen.stop()).catch(() => undefined),
  };
}
