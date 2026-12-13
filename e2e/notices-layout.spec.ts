import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { dropFiles, ohifFrame, openCtAvm, viewportInk, waitForViewer } from './fixtures/ohif';
import {
  expectNothingFloatsOverWork,
  exposeStores,
  failingSaveDialog,
  openCtWithResult,
  setStores,
  statusBarLayout,
  stubDesktopUpdate,
} from './fixtures/notices';

/**
 * Acceptance criterion 15 of issue #138, the main proof: at every window size
 * and zoom of the wave 4 first-use test and of the radiologist simulation, in
 * both themes, nothing with `position: fixed` lies on the viewer and no
 * notice lies on a control it does not contain. The states are the ones that
 * broke the rule before: the first visit (the old "Ready to work offline"
 * card, F-24), a study open with the side panel collapsed, one error, three
 * long errors, the error after leaving for Home (F-08), the rail's shortcut
 * hint (F-23) and the desktop app with an update waiting.
 *
 * Zoom is emulated the way a browser lays a zoomed page out: a smaller CSS
 * viewport. Layout does not depend on the device scale, so each state is set
 * up once and the window is resized through every size; NOTICE_SHOTS_SCALE
 * only sets the scale of the screenshots. The study is the real head and neck
 * CT in examples/, with the example threshold model run on it. The save
 * dialog is replaced by one whose write fails with a long "not enough free
 * space" message, and the desktop updater's answer is stubbed; everything
 * else is the app's own.
 *
 * NOTICE_SHOTS=<folder> also writes a screenshot of every state there, for
 * the sizes in NOTICE_SHOTS_SIZES (comma separated, e.g. "911x512,1440x900";
 * every size when unset).
 */

/** Windows at 100, 125 and 150 % (wave 4 first-use test), as CSS sizes. */
const WINDOWS = [
  [1024, 768],
  [1280, 720],
  [1366, 768],
  [1440, 900],
  [1920, 1080],
] as const;
const ZOOMS = [1, 1.25, 1.5] as const;
/** The radiologist simulation's sizes, already CSS sizes (911x512 is 1366x768 at 150 %, 1152x720 is 1440x900 at 125 %). */
const SIMULATION = ['911x512', '1152x720', '1366x768', '1440x900', '1920x1080'];

interface Size {
  name: string;
  width: number;
  height: number;
}

const SIZES: Size[] = [
  ...new Set([...WINDOWS.flatMap(([w, h]) => ZOOMS.map((z) => `${Math.round(w / z)}x${Math.round(h / z)}`)), ...SIMULATION]),
].map((name) => {
  const [width, height] = name.split('x').map(Number) as [number, number];
  return { name, width, height };
});

const SHOTS = process.env.NOTICE_SHOTS;
const SHOT_SCALE = Number(process.env.NOTICE_SHOTS_SCALE ?? 1);
const SHOT_SIZES = process.env.NOTICE_SHOTS_SIZES?.split(',').map((s) => s.trim());

const statusBar = (page: Page) => page.getByRole('contentinfo', { name: 'Status' });
const railItem = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name, exact: true });
const problemsItem = (page: Page, n: number) => statusBar(page).getByRole('button', { name: n === 1 ? '1 problem' : `${n} problems` });

type Theme = 'dark' | 'light';

const themeOf = (page: Page): Promise<Theme> =>
  page.evaluate(() => (document.documentElement.classList.contains('dark') ? 'dark' : 'light'));

async function setTheme(page: Page, theme: Theme): Promise<void> {
  if ((await themeOf(page)) !== theme) await page.getByRole('button', { name: `Switch to ${theme} theme` }).click();
  await expect.poll(() => themeOf(page)).toBe(theme);
}

/** A screenshot of `state` at `size`, if asked for (NOTICE_SHOTS). */
async function shot(page: Page, size: Size, state: string): Promise<void> {
  if (!SHOTS || (SHOT_SIZES && !SHOT_SIZES.includes(size.name))) return;
  const dir = join(SHOTS, `${size.name}-${await themeOf(page)}`);
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${state.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`) });
}

async function newPage(browser: Browser, serviceWorkers: 'allow' | 'block'): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOT_SCALE, serviceWorkers });
  return context.newPage();
}

/**
 * Check the layout rule for one state at every size, dark then light.
 * `prepare` runs after each theme switch (the click moves focus: put it
 * back); `also` runs at each size after the rule.
 */
async function everySize(
  page: Page,
  state: string,
  { prepare, also }: { prepare?: () => Promise<void>; also?: (size: Size) => Promise<void> } = {}
): Promise<void> {
  for (const theme of ['dark', 'light'] as const) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setTheme(page, theme);
    await prepare?.();
    for (const size of SIZES) {
      await page.setViewportSize({ width: size.width, height: size.height });
      await expectNothingFloatsOverWork(page, `${size.name}, ${theme}, ${state}`);
      await also?.(size);
      await shot(page, size, state);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

test.describe.configure({ timeout: 900_000 });

test('the first visit: offline use is a status-bar item that covers no task card and does not claim "ready"', async ({ browser }) => {
  const page = await newPage(browser, 'allow');
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto('/');
  await expect(page.getByRole('main', { name: 'Home' })).toBeVisible();
  // The service worker has installed the app shell and nothing else: the item does not say "ready" (F-24).
  const offline = statusBar(page).getByRole('link', { name: 'Offline use: app only' });
  await expect(offline).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText(/ready to work offline/i)).toHaveCount(0);
  await everySize(page, '1 first visit', {
    also: async () => {
      // In the status bar at every size: the Home cards are above it.
      const item = (await offline.boundingBox())!;
      const bar = (await statusBar(page).boundingBox())!;
      expect(item.y).toBeGreaterThanOrEqual(bar.y - 0.5);
      expect(item.y + item.height).toBeLessThanOrEqual(bar.y + bar.height + 0.5);
    },
  });
  expect(pageErrors).toEqual([]);
  await page.context().close();
});

test('a study and its errors: nothing on the viewer, its slice index or a control, and an error stays with its workspace', async ({ browser }) => {
  const page = await newPage(browser, 'block');
  await failingSaveDialog(page.context(), { numbered: true });
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  // The real CT, with a model result: the Export step's save buttons are what will fail.
  await openCtWithResult(page);
  const save = page.getByRole('button', { name: 'Save NIfTI (.nii.gz)' });
  // Narrowing the window into drawers closes the side panel (#139), and it stays closed: open it again to save.
  const saveNow = async () => {
    if ((await railItem(page, 'Review').getAttribute('aria-expanded')) === 'false') await railItem(page, 'Review').click();
    await save.click();
  };

  // A study open, the side panel collapsed: the old card lay on the viewer here.
  await railItem(page, 'Review').click();
  await expect(railItem(page, 'Review')).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(async () => viewportInk(await ohifFrame(page)), { timeout: 90_000 }).toBeGreaterThan(2000);
  await everySize(page, '2 study open, panel collapsed');
  await railItem(page, 'Review').click();
  await expect(railItem(page, 'Review')).toHaveAttribute('aria-expanded', 'true');

  // The rail's shortcut hint (F-23): under the rail, in the status bar, not on the side panel's first rows.
  const hint = statusBar(page).getByRole('tooltip');
  const hover = async () => {
    await railItem(page, 'Review').hover();
    await expect(hint).toHaveText(/^(Alt\+Shift\+1|⌥⇧1) Radiology · (Alt\+Shift\+2|⌥⇧2) Pathology$/);
  };
  await everySize(page, '3 rail shortcut hint', {
    prepare: hover,
    also: async (size) => {
      // The rule moved the pointer away: put it back on the item.
      await hover();
      const tip = (await hint.boundingBox())!;
      const bar = (await statusBar(page).boundingBox())!;
      expect(tip.y).toBeGreaterThanOrEqual(bar.y - 0.5);
      expect(tip.y + tip.height).toBeLessThanOrEqual(bar.y + bar.height + 0.5);
      // Below about 940 px the side panel is a drawer (#139) and is closed here: then there is no panel to lie on.
      const side = page.getByRole('complementary', { name: 'Radiology panel' });
      if (await side.isVisible()) {
        const panel = (await side.boundingBox())!;
        expect(tip.y).toBeGreaterThanOrEqual(panel.y + panel.height - 0.5);
      }
      // Nor does it lie on a control of the status bar.
      const covered = await hint.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return Array.from(document.querySelectorAll('footer button, footer a[href]'))
          .filter((c) => {
            const b = c.getBoundingClientRect();
            return Math.min(r.right, b.right) - Math.max(r.left, b.left) > 1 && Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top) > 1;
          })
          .map((c) => (c.textContent ?? '').trim());
      });
      expect(covered, `${size.name}: the hint lies on status-bar controls`).toEqual([]);
    },
  });
  await page.mouse.move(700, 300);
  await expect(hint).toHaveCount(0);

  // One error. Focus on its line holds it (it folds into "1 problem" after 8 s otherwise).
  const alert = page.getByRole('alert', { name: 'Errors' });
  const hold = async () => {
    await expect(alert).toBeVisible();
    await alert.getByRole('button', { name: 'Details' }).focus();
  };
  const stillShown = async () => expect(alert).toBeVisible();
  await saveNow();
  await expect(alert).toContainText('Export failed');
  await expect(problemsItem(page, 1)).toBeVisible();
  await everySize(page, '4 one error', { prepare: hold, also: stillShown });

  // Three long errors: before, a card 426 px tall on the viewer.
  await saveNow();
  await expect(problemsItem(page, 2)).toBeVisible();
  await saveNow();
  await expect(problemsItem(page, 3)).toBeVisible();
  await expect(alert.locator('[title*="/attempt-3/"]')).toBeVisible();
  await everySize(page, '5 three long errors', { prepare: hold, also: stillShown });
  // The same with the panel collapsed (narrowing into drawers may have closed it already, #139).
  if ((await railItem(page, 'Review').getAttribute('aria-expanded')) === 'true') await railItem(page, 'Review').click();
  await expect(railItem(page, 'Review')).toHaveAttribute('aria-expanded', 'false');
  await everySize(page, '6 three long errors, panel collapsed', { prepare: hold, also: stillShown });

  // The Problems list is opened by the user, so it may cover the page: inside the window, half its height at most.
  await everySize(page, '7 problems list', {
    also: async (size) => {
      await problemsItem(page, 3).click();
      const list = page.getByRole('dialog', { name: 'Problems' });
      await expect(list.getByRole('listitem')).toHaveCount(3);
      const box = (await list.boundingBox())!;
      const bar = (await statusBar(page).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(size.width);
      expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
      expect(box.height).toBeLessThanOrEqual(size.height / 2 + 1);
      expect(box.width).toBeLessThanOrEqual(320);
      // In a short window the list scrolls; "Dismiss all" and "Close" stay below it and draw over none of it.
      const rows = (await list.getByRole('list', { name: 'Problems' }).boundingBox())!;
      const dismissAll = (await list.getByRole('button', { name: 'Dismiss all' }).boundingBox())!;
      expect(rows.y + rows.height).toBeLessThanOrEqual(dismissAll.y);
      expect(dismissAll.y + dismissAll.height).toBeLessThanOrEqual(box.y + box.height);
      await shot(page, size, '7 problems list open');
      await page.keyboard.press('Escape');
      await expect(list).toHaveCount(0);
      await expect(problemsItem(page, 3)).toBeFocused();
    },
  });

  // F-08: the error line does not follow the user to Home. The problems stay one press away in the status bar.
  await railItem(page, 'Review').click();
  await expect(railItem(page, 'Review')).toHaveAttribute('aria-expanded', 'true');
  await saveNow();
  await expect(problemsItem(page, 4)).toBeVisible();
  await expect(alert).toBeVisible();
  await railItem(page, 'Home').click();
  await expect(page.getByRole('main', { name: 'Home' })).toBeVisible();
  // At once: the line's own 8 s clock must not be what removes it.
  await expect(alert).toHaveCount(0, { timeout: 1_000 });
  await expect(problemsItem(page, 4)).toBeVisible();
  await everySize(page, '8 home after an error', { also: async () => expect(alert).toHaveCount(0) });
  // Back in Review the study is still open; the errors stay in the list until dismissed, and the line does not come back.
  await railItem(page, 'Review').click();
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('CT_AVM.nii.gz');
  await expect(alert).toHaveCount(0);
  await expect(problemsItem(page, 4)).toBeVisible();

  expect(pageErrors).toEqual([]);
  await page.context().close();
});

test('the desktop app with an update waiting: the item covers nothing, and its dialog fits every window', async ({ browser }) => {
  const page = await newPage(browser, 'block');
  await stubDesktopUpdate(page);
  await page.goto('/');
  const update = statusBar(page).getByRole('button', { name: 'Update ready' });
  await expect(update).toBeVisible({ timeout: 60_000 });
  await everySize(page, '9 desktop update, home');

  await page.goto('/#/radiology');
  await waitForViewer(page);
  await openCtAvm(page);
  await railItem(page, 'Review').click();
  await expect(railItem(page, 'Review')).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(async () => viewportInk(await ohifFrame(page)), { timeout: 90_000 }).toBeGreaterThan(2000);
  await everySize(page, '10 desktop update, review, panel collapsed', {
    also: async (size) => {
      // Its dialog: inside the window, half its height at most, and the title on one line.
      await update.click();
      const dialog = page.getByRole('dialog', { name: 'TAMIAS 0.16.0-rc.1 is ready to install' });
      const d = (await dialog.boundingBox())!;
      expect(d.x).toBeGreaterThanOrEqual(0);
      expect(d.y).toBeGreaterThanOrEqual(0);
      expect(d.x + d.width).toBeLessThanOrEqual(size.width);
      expect(d.height).toBeLessThanOrEqual(size.height / 2 + 1);
      expect((await dialog.getByRole('heading').boundingBox())!.height).toBeLessThanOrEqual(22);
      await shot(page, size, '11 desktop update dialog');
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    },
  });
  await page.context().close();
});

/**
 * H2 of the review of #138: with everything the status bar can show at once
 * (a long running-job text on the left, the error line, problems, "Update
 * ready", offline use, no network, the rail hint), at the narrow sizes and
 * zooms where it fell apart, nothing in the bar overlaps and every control is
 * whole, 24 px tall and reachable. The states are set in the app's own stores
 * (exposeStores); the error is a real one, a dropped file that is not an image.
 */
const NARROW: Size[] = [
  ['683x384', 683, 384],
  ['1024x768@150', 683, 512],
  ['1280x720@125', 1024, 576],
  ['1280x720@150', 853, 480],
  ['1366x768@125', 1093, 614],
  ['1366x768@150', 911, 512],
  ['1440x900@125', 1152, 720],
  ['1440x900@150', 960, 600],
].map(([name, width, height]) => ({ name: name as string, width: width as number, height: height as number }));

/** 70 characters. */
const LONG_STAGE = 'Running the whole-body segmentation model on the chest CT, slab 3 of 9';

test('everything in the status bar at once, at narrow sizes and zooms: nothing overlaps, every control is whole and reachable', async ({ browser }) => {
  expect(LONG_STAGE).toHaveLength(70);
  const page = await newPage(browser, 'allow');
  await exposeStores(page);
  await page.goto('/#/radiology');
  const offline = statusBar(page).locator('[data-status-item="offline"]');
  await expect(offline).toBeVisible({ timeout: 90_000 });
  await waitForViewer(page);
  // A real error: a file that is not an image, with a long name, dropped on the viewer's dropzone; and two older ones.
  await page.evaluate(() => {
    const w = window as unknown as { __setApp(f: (s: { errors: unknown[] }) => unknown): void };
    w.__setApp((s) => ({ errors: [...s.errors, { message: 'Export failed: not enough free space on the device' }, { message: 'SAM: no slice is shown' }] }));
  });
  await expect(problemsItem(page, 2)).toBeVisible();
  const name = 'PATIENT_0000123456_ABDOMEN_PELVIS_W_CONTRAST_PORTAL_VENOUS_PHASE_2.5MM_AXIAL_RECON_series_0000000042.nii.gz';
  await dropFiles(page.getByTestId('image-dropzone'), [{ name, base64: Buffer.from('this is not an image at all').toString('base64') }]);
  await expect(problemsItem(page, 3)).toBeVisible({ timeout: 30_000 });
  const alert = page.getByRole('alert', { name: 'Errors' });
  // "Make available offline" is running too (N4: it gives way first).
  await setStores(page, { progress: { active: true, stage: LONG_STAGE, fraction: 0.42 } }, { updateReady: true, held: true, offlineSaving: 42 });
  await page.context().setOffline(true);
  await expect(statusBar(page).getByRole('button', { name: 'Update ready' })).toBeVisible();
  await expect(alert).toBeVisible();
  const hint = statusBar(page).getByRole('tooltip');

  for (const [theme, size] of (['dark', 'light'] as const).flatMap((t) => NARROW.map((n) => [t, n] as const))) {
    if ((await themeOf(page)) !== theme) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await setTheme(page, theme);
    }
    await page.setViewportSize({ width: size.width, height: size.height });
    // The error line, with the pointer on a rail item: the hint gives way to the error.
    await railItem(page, 'Library').hover();
    await page.waitForTimeout(150);
    await expect(alert).toBeVisible();
    await expect(hint).toHaveCount(0);
    await expect(alert.getByText('Error', { exact: true })).toBeVisible();
    await expect(alert.getByRole('button', { name: 'Details' })).toBeVisible();
    // Offline is said even while the error takes the room of the plain facts (L4).
    await expect(statusBar(page).getByText('Offline', { exact: true })).toBeVisible();
    expect(await statusBarLayout(page), `${size.name}, error line`).toEqual([]);
    await shot(page, size, '12 everything at once, error');

    // Folded: the hint is shown, with everything else.
    await page.evaluate(() => {
      const w = window as unknown as { __setNotices(f: (s: { fresh: unknown }) => unknown): void; __fresh?: unknown };
      w.__setNotices((s) => ((w.__fresh = s.fresh), { fresh: null, held: false }));
    });
    await expect(alert).toHaveCount(0);
    await railItem(page, 'Library').hover();
    await expect(hint).toBeVisible();
    expect(await statusBarLayout(page), `${size.name}, rail hint`).toEqual([]);
    await shot(page, size, '13 everything at once, rail hint');
    // Back to the error line for the next size.
    await page.mouse.move(Math.round(size.width / 2), 4);
    await page.evaluate(() => {
      const w = window as unknown as { __setNotices(f: () => unknown): void; __fresh?: unknown };
      w.__setNotices(() => ({ fresh: w.__fresh, held: true }));
    });
  }
  await page.context().setOffline(false);
  await page.context().close();
});
