import { expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { addModelInReview, example, openCtAvm, waitForViewer } from './ohif';

/**
 * The text of the error line in the status bar, as a person sees it. The line
 * also holds a second copy, the alert's words for screen readers (said at
 * most once every 2 s, M5); that copy is hidden from sight, and the visible
 * text is hidden from screen readers, so each meets the sentence once.
 */
export function shownError(page: Page, text: string | RegExp): Locator {
  return page.locator('[data-notice="error"] [data-status-text]').getByText(text);
}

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

/**
 * For layout tests only: reach the app's two stores from the page, as
 * `window.__setApp` (the app store's `set`) and `window.__setNotices` (the
 * notice store's), by rewriting the built main script as it is served. The
 * app ships nothing for this. Call before the first `goto`, with no service
 * worker in control yet (a worker's requests bypass `page.route`).
 */
export async function exposeStores(page: Page): Promise<void> {
  await page.route(/\/assets\/index-[^/]+\.js$/, async (route) => {
    const response = await route.fetch();
    let body = await response.text();
    if (body.includes('setProgress:')) {
      const app = /setProgress:([\w$]+)=>([\w$]+)\(([\w$]+)=>\(\{progress:/;
      const notices = /setHint:([\w$]+)=>([\w$]+)\(\{hint:/;
      if (!app.test(body) || !notices.test(body)) throw new Error('exposeStores: the stores are not where this helper looks for them');
      body = body
        .replace(app, (m, _a: string, set: string) => `__exposeApp:(window.__setApp=${set},0),${m}`)
        .replace(notices, (m, _a: string, set: string) => `__exposeNotices:(window.__setNotices=${set},0),${m}`);
    }
    await route.fulfill({ response, body });
  });
}

/**
 * `window.__setApp` / `window.__setNotices` (see {@link exposeStores}) with a
 * partial state. `updateReady: true` in `notices` stands for a waiting web
 * version (a function, which cannot be passed in as it is).
 */
export async function setStores(page: Page, app: Record<string, unknown> | null, notices: Record<string, unknown> | null = null): Promise<void> {
  await page.evaluate(
    ({ app, notices }) => {
      const w = window as unknown as { __setApp(s: unknown): void; __setNotices(s: unknown): void };
      if (app) w.__setApp(app);
      if (notices) {
        const { updateReady, ...rest } = notices as { updateReady?: boolean };
        w.__setNotices(updateReady ? { ...rest, reloadForUpdate: () => undefined } : rest);
      }
    },
    { app, notices }
  );
}

/**
 * The status bar's own layout rule (H2 of the review of #138): its items do
 * not overlap, each control is whole inside the bar and the window, at least
 * 24 px tall, and is what a click at its centre reaches.
 */
export async function statusBarLayout(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const bar = document.querySelector('footer[aria-label="Status"]')!;
    const b = bar.getBoundingClientRect();
    const seen = (el: Element) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width >= 1 && r.height >= 1 && s.visibility !== 'hidden' && r.top < b.bottom - 1;
    };
    const say = (el: Element) => `"${(el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 30)}"`;
    const controls = Array.from(bar.querySelectorAll('button, a[href]')).filter(seen);
    // Text that is not a control: the left items, the rail hint, the error's own text.
    const texts = Array.from(bar.querySelectorAll('[data-status-text]')).filter(seen);
    const items = [...controls, ...texts];
    const out: string[] = [];
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const A = items[i]!;
        const B = items[j]!;
        if (A.contains(B) || B.contains(A)) continue;
        const r1 = A.getBoundingClientRect();
        const r2 = B.getBoundingClientRect();
        const ox = Math.min(r1.right, r2.right) - Math.max(r1.left, r2.left);
        const oy = Math.min(r1.bottom, r2.bottom) - Math.max(r1.top, r2.top);
        if (ox > 0.5 && oy > 0.5) out.push(`${say(A)} overlaps ${say(B)} by ${Math.round(ox)} px`);
      }
    }
    // A text that does not cut itself must fit its box: otherwise it is drawn over its neighbour.
    for (const t of texts) {
      if (getComputedStyle(t).overflowX !== 'visible') continue;
      if ((t as HTMLElement).scrollWidth > (t as HTMLElement).clientWidth + 1) out.push(`${say(t)} spills out of its box`);
    }
    // What gives way first (N4): "Offline use" shrinks to its icon before the error text or the running job is cut,
    // and the job's percentage is the first thing it shows.
    const cut = (el: Element | null) => !!el && seen(el) && (el as HTMLElement).scrollWidth > (el as HTMLElement).clientWidth + 1;
    const errorText = bar.querySelector('[data-notice="error"] .truncate');
    const run = Array.from(bar.querySelectorAll<HTMLElement>('[data-status-text][title*="%"]')).find(seen) ?? null;
    const runText = run?.querySelector('.truncate') ?? null;
    const offline = bar.querySelector('[data-status-item="offline"]');
    const offlineWidth = offline && seen(offline) ? offline.getBoundingClientRect().width : 0;
    for (const [name, el] of [['the error text', errorText], ['the running job', runText]] as const) {
      if (cut(el) && offlineWidth > 50) out.push(`"Offline use" keeps ${Math.round(offlineWidth)} px while ${name} is cut`);
    }
    if (run) {
      const pct = /\d+%/.exec(run.getAttribute('title') ?? '')?.[0] ?? '';
      const text = (run.textContent ?? '').trim();
      if (!text.startsWith(pct)) out.push(`the running job does not show its percentage first ("${text.slice(0, 20)}")`);
      else {
        // The percentage is drawn inside what the item and its text let show.
        const walk = document.createTreeWalker(run, NodeFilter.SHOW_TEXT);
        for (let node = walk.nextNode(); node; node = walk.nextNode()) {
          const at = (node.textContent ?? '').indexOf(pct);
          if (at < 0) continue;
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + pct.length);
          const right = range.getBoundingClientRect().right;
          const clip = Math.min(run.getBoundingClientRect().right, (node.parentElement ?? run).getBoundingClientRect().right);
          if (right > clip + 0.5) out.push(`the running job's ${pct} is cut`);
          break;
        }
      }
    }
    for (const c of controls) {
      const r = c.getBoundingClientRect();
      if (r.left < b.left - 0.5 || r.right > b.right + 0.5 || r.right > window.innerWidth + 0.5 || r.left < -0.5) out.push(`${say(c)} is cut by the bar or the window`);
      if (r.height < 23.5) out.push(`${say(c)} is ${r.height.toFixed(1)} px tall`);
      if (r.width < 23.5) out.push(`${say(c)} is ${r.width.toFixed(1)} px wide`);
      const hit = document.elementFromPoint(Math.min(r.left + r.width / 2, window.innerWidth - 1), r.top + r.height / 2);
      if (!hit || !c.contains(hit)) out.push(`${say(c)} cannot be reached: a click at its centre lands on ${hit ? say(hit) : 'nothing'}`);
    }
    return out;
  });
}
