import { expect, type BrowserContext, type Page } from '@playwright/test';
import { addModelInReview, example, openCtAvm, waitForViewer } from './ohif';

/**
 * The layout rule for notices (issue #138, acceptance criterion 15):
 *
 *  1. nothing with `position: fixed` lies on the viewer;
 *  2. no notice, and nothing with `position: fixed`, lies on a button, link,
 *     select, tab or field that it does not contain;
 *  3. no notice lies on the viewer;
 *  4. every notice is whole: inside the window and not cut by its container.
 *
 * A notice is any element marked `data-notice` (the status-bar items and
 * messages, the storage strip). The viewer is `#viewer` in Radiology and the
 * "Whole-slide viewer" section in Pathology. Call it with nothing open that
 * the user asked for (a dialog or menu opened by a click may cover the page).
 */

export interface Rect {
  x: number;
  y: number;
  right: number;
  bottom: number;
}

export interface NoticeLayout {
  window: { width: number; height: number };
  viewer: Rect | null;
  /** Visible elements with `position: fixed`. */
  fixed: { what: string; rect: Rect }[];
  /** Visible `data-notice` elements. */
  notices: { what: string; rect: Rect }[];
  /** Human-readable rule breaks; empty when the layout is right. */
  problems: string[];
}

export async function noticeLayout(page: Page): Promise<NoticeLayout> {
  return page.evaluate(() => {
    const rectOf = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, right: r.right, bottom: r.bottom };
    };
    type R = ReturnType<typeof rectOf>;
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      const s = getComputedStyle(el);
      if (s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) === 0) return false;
      // Inside the window at all.
      return r.right > 0 && r.bottom > 0 && r.left < window.innerWidth && r.top < window.innerHeight;
    };
    // More than a hairline: borders that touch are not an overlap.
    const overlap = (a: R, b: R) =>
      Math.min(a.right, b.right) - Math.max(a.x, b.x) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y) > 1;
    const name = (el: Element) => {
      const label = el.getAttribute('aria-label') || (el.textContent ?? '').trim().replace(/\s+/g, ' ');
      return `<${el.tagName.toLowerCase()}> "${label.slice(0, 50)}"`;
    };
    const all = (selector: string) => Array.from(document.querySelectorAll(selector)).filter(visible);
    /** The part of an element that can be seen: what is left after every scrolling ancestor has cut it. */
    const shown = (el: Element): R | null => {
      const r = rectOf(el);
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const s = getComputedStyle(p);
        if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
        const c = rectOf(p);
        r.x = Math.max(r.x, c.x);
        r.y = Math.max(r.y, c.y);
        r.right = Math.min(r.right, c.right);
        r.bottom = Math.min(r.bottom, c.bottom);
        if (r.right - r.x < 1 || r.bottom - r.y < 1) return null;
      }
      return r;
    };

    const viewerEl = all('#viewer')[0] ?? all('section[aria-label="Whole-slide viewer"]')[0] ?? null;
    const viewer = viewerEl ? rectOf(viewerEl) : null;
    const fixedEls = Array.from(document.querySelectorAll('body *')).filter(
      (el) => getComputedStyle(el).position === 'fixed' && visible(el)
    );
    const noticeEls = all('[data-notice]');
    const controls = all(
      'button, a[href], select, input, textarea, summary, [role="tab"], [role="radio"], [role="button"], [role="link"], [role="menuitem"]'
    );

    const problems: string[] = [];
    for (const el of fixedEls) {
      if (viewer && overlap(rectOf(el), viewer)) problems.push(`fixed ${name(el)} lies on the viewer`);
    }
    for (const el of noticeEls) {
      const r = rectOf(el);
      if (viewer && overlap(r, viewer)) problems.push(`notice ${name(el)} lies on the viewer`);
      if (r.x < -0.5 || r.y < -0.5 || r.right > window.innerWidth + 0.5 || r.bottom > window.innerHeight + 0.5) {
        problems.push(`notice ${name(el)} is partly outside the window`);
      }
      // Cut by a container that hides its overflow (the status bar does).
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const s = getComputedStyle(p);
        if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
        const c = rectOf(p);
        if (r.x < c.x - 0.5 || r.y < c.y - 0.5 || r.right > c.right + 0.5 || r.bottom > c.bottom + 0.5) {
          problems.push(`notice ${name(el)} is cut off by ${name(p)}`);
          break;
        }
      }
    }
    for (const el of new Set([...fixedEls, ...noticeEls])) {
      const r = rectOf(el);
      for (const c of controls) {
        if (el === c || el.contains(c) || c.contains(el)) continue;
        // A control scrolled out of its panel is not covered by what is drawn there.
        const seen = shown(c);
        if (seen && overlap(r, seen)) problems.push(`${name(el)} lies on the control ${name(c)}`);
      }
    }
    return {
      window: { width: window.innerWidth, height: window.innerHeight },
      viewer,
      fixed: fixedEls.map((el) => ({ what: name(el), rect: rectOf(el) })),
      notices: noticeEls.map((el) => ({ what: name(el), rect: rectOf(el) })),
      problems: [...new Set(problems)],
    };
  });
}

/** Assert the layout rule above. `where` names the state in the failure message. */
export async function expectNothingFloatsOverWork(page: Page, where = ''): Promise<NoticeLayout> {
  // Let a hover tooltip or a transition from the last click finish.
  await page.mouse.move(Math.round((page.viewportSize()?.width ?? 800) / 2), 4);
  await page.waitForTimeout(200);
  const layout = await noticeLayout(page);
  expect(layout.problems, `${where ? `${where}: ` : ''}notices and fixed elements must not cover the work`).toEqual([]);
  return layout;
}

/**
 * The desktop app with an update waiting: the updater plugin's answer is
 * stubbed, as the wave 4 first-use test did. `version` and `notes` are what
 * latest.json would carry.
 */
export async function stubDesktopUpdate(
  page: Page,
  update: { version: string; notes: string } = {
    version: '0.16.0-rc.1+build.20261213',
    notes:
      '## What changed\n\nThis release adds the comparison bundle export, fixes the window level preset menu for MR series opened from NIfTI files, and makes the pathology tile cache use less memory on slides larger than 100,000 px.\n\n- Faster first paint\n\nIt also updates the bundled viewer and the model runtime; the first start after the update takes longer than usual while they are unpacked.',
  }
): Promise<void> {
  await page.addInitScript((u) => {
    const w = window as unknown as Record<string, unknown>;
    w.__desktopCalls = [];
    w.__TAURI_INTERNALS__ = {
      invoke: async (cmd: string) => {
        (w.__desktopCalls as string[]).push(cmd);
        if (cmd === 'plugin:updater|check') {
          return { rid: 7, available: true, currentVersion: '0.15.0', version: u.version, date: '2026-12-13T10:00:00Z', body: u.notes, rawJson: {} };
        }
        throw new Error(`not available in this test: ${cmd}`);
      },
      transformCallback: (cb: unknown) => {
        const id = Math.floor(Math.random() * 1e9);
        w[`_${id}`] = cb;
        return id;
      },
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    };
  }, update);
}

/** The folder the failing save dialog names: long enough to need shortening. */
const SAVE_FOLDER = '/Volumes/Research-Share/Radiology/2026/Q4/model-outputs';

/**
 * Replace the save dialog by one whose write fails, as a full disk does. The
 * app's own export code reports it. With `numbered`, each attempt names
 * another folder, so every failure is a different error.
 */
export async function failingSaveDialog(target: Page | BrowserContext, { numbered = false } = {}): Promise<void> {
  await target.addInitScript(
    ({ folder, numbered }) => {
      let attempt = 0;
      (window as unknown as { showSaveFilePicker: unknown }).showSaveFilePicker = async (o: { suggestedName: string }) => {
        attempt++;
        const path = `${folder}/${numbered ? `attempt-${attempt}/` : ''}${o.suggestedName}`;
        throw new DOMException(`The destination ${path} could not be written: not enough free space on the device`, 'QuotaExceededError');
      };
    },
    { folder: SAVE_FOLDER, numbered }
  );
}

/**
 * Open the real head and neck CT (examples/CT_AVM.nii.gz), run the example
 * threshold model on it and wait for the result: the Export step is shown,
 * with its save buttons.
 */
export async function openCtWithResult(page: Page): Promise<void> {
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await openCtAvm(page);
  await page.getByRole('tab', { name: 'Run' }).click();
  await addModelInReview(page, [example('threshold_seg.onnx'), example('threshold_seg.json')]);
  const run = page.getByRole('button', { name: 'Run model on this series' });
  await expect(run).toBeEnabled({ timeout: 30_000 });
  await run.click();
  await expect(page.getByRole('tab', { name: 'Export' })).toHaveAttribute('aria-selected', 'true', { timeout: 180_000 });
  await expect(page.getByRole('button', { name: 'Save NIfTI (.nii.gz)' })).toBeEnabled({ timeout: 30_000 });
}
