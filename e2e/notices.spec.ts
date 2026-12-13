import { expect, test, type Page } from '@playwright/test';
import { addModelInReview, dropFiles, example, openCtAvm, waitForViewer } from './fixtures/ohif';
import { expectNothingFloatsOverWork, failingSaveDialog, noticeLayout, openCtWithResult, stubDesktopUpdate } from './fixtures/notices';

/**
 * Notices (issue #138): everything the app has to say is in the status bar.
 * The layout rule itself, over every window size, is e2e/notices-layout.spec.ts;
 * this file is what the notices say and do. Studies are the real head and
 * neck CT in examples/.
 */

const statusBar = (page: Page) => page.getByRole('contentinfo', { name: 'Status' });
const railItem = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name, exact: true });

const WRITE_FAILED = /^Export failed: The destination \/Volumes\/Research-Share\/Radiology\/2026\/Q4\/model-outputs\/\S+\.nii\.gz could not be written: not enough free space on the device$/;

test.describe('errors', () => {
  test.use({ serviceWorkers: 'block', permissions: ['clipboard-read', 'clipboard-write'] });

  test('the same error is one problem with a count; it can be read in full, copied and dismissed', async ({ page }) => {
    test.setTimeout(300_000);
    await failingSaveDialog(page);
    await openCtWithResult(page);
    const save = page.getByRole('button', { name: 'Save NIfTI (.nii.gz)' });
    const alert = page.getByRole('alert', { name: 'Errors' });

    await save.click();
    await expect(alert).toContainText('Error');
    // The long path is shortened in the middle; the whole message is the tooltip.
    await expect(alert).toContainText(/The destination \/Volumes\/Research-Share\/…\S{24} could not be written/);
    const full = (await alert.locator('[title^="Export failed"]').getAttribute('title'))!;
    expect(full).toMatch(WRITE_FAILED);
    // One line in the status bar: it cannot grow over the viewer.
    const bar = (await statusBar(page).boundingBox())!;
    const line = (await alert.boundingBox())!;
    expect(line.y).toBeGreaterThanOrEqual(bar.y);
    expect(line.height).toBeLessThanOrEqual(bar.height);
    await expectNothingFloatsOverWork(page, 'one error');

    for (let i = 0; i < 3; i++) {
      await expect(save).toBeEnabled();
      await save.click();
    }
    // Four identical failures are one problem, four times.
    await expect(alert).toContainText('4 times');
    const item = statusBar(page).getByRole('button', { name: '1 problem' });
    await expect(item).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(1);
    // The alert is the only live region for it: no polite wrapper around it (E-04).
    expect(await alert.evaluate((el) => el.closest('[aria-live], [role="status"]') === null)).toBe(true);

    // "Details" opens the Problems list, where the text is whole.
    await alert.getByRole('button', { name: 'Details' }).click();
    const list = page.getByRole('dialog', { name: 'Problems' });
    await expect(list).toBeVisible();
    await expect(alert).toHaveCount(0);
    await expect(item).toHaveAttribute('aria-expanded', 'true');
    const row = list.getByRole('listitem');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Error');
    await expect(row).toContainText('4 times');
    await expect(row.getByText(full, { exact: true })).toBeVisible();

    await row.getByRole('button', { name: 'Copy' }).click();
    await expect(row.getByRole('button', { name: 'Copied' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${full} (4 times)`);

    // Esc closes the list and gives focus back to the item.
    await page.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
    await expect(item).toBeFocused();
    await expect(item).toHaveAttribute('aria-expanded', 'false');

    // Dismissing the last problem removes the item; focus is not left on nothing.
    await page.keyboard.press('Enter');
    await list.getByRole('listitem').getByRole('button', { name: 'Dismiss' }).click();
    await expect(list).toHaveCount(0);
    await expect(item).toHaveCount(0);
    expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
    // The study and its result are still there.
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('CT_AVM.nii.gz');
    await expect(save).toBeEnabled();
  });

  test('an error is spelled out for 8 s, waits while it has focus, and Esc folds it; different errors are listed newest first', async ({ page }) => {
    test.setTimeout(300_000);
    await failingSaveDialog(page, { numbered: true });
    await openCtWithResult(page);
    const save = page.getByRole('button', { name: 'Save NIfTI (.nii.gz)' });
    const alert = page.getByRole('alert', { name: 'Errors' });
    const item = (n: number) => statusBar(page).getByRole('button', { name: n === 1 ? '1 problem' : `${n} problems` });

    // Esc, with focus anywhere in the shell, closes the newest notice. The problem stays.
    await save.click();
    await expect(alert.locator('[title*="/attempt-1/"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(alert).toHaveCount(0);
    await expect(item(1)).toBeVisible();

    // With focus on it, the line waits.
    await save.click();
    await expect(alert.locator('[title*="/attempt-2/"]')).toBeVisible();
    await alert.getByRole('button', { name: 'Details' }).focus();
    await page.waitForTimeout(9_000);
    await expect(alert).toBeVisible();

    // Left alone, it folds into the item after 8 s. Nothing removes the item.
    await save.focus();
    await expect(alert).toHaveCount(0, { timeout: 12_000 });
    await page.waitForTimeout(2_000);
    await expect(item(2)).toBeVisible();

    // In forced colours an error is still marked: an icon and the word "Error".
    await page.emulateMedia({ forcedColors: 'active' });
    await save.click();
    await expect(alert.locator('[title*="/attempt-3/"]')).toBeVisible();
    await expect(alert.getByText('Error', { exact: true })).toBeVisible();
    await expect(alert.locator('svg').first()).toBeVisible();
    await page.emulateMedia({ forcedColors: 'none' });

    // The list: newest first. Dismiss one and it stays open; "Dismiss all" clears it.
    await item(3).click();
    const list = page.getByRole('dialog', { name: 'Problems' });
    await expect(list.getByRole('listitem')).toHaveText([/attempt-3/, /attempt-2/, /attempt-1/]);
    await list.getByRole('listitem').first().getByRole('button', { name: 'Dismiss' }).click();
    await expect(list.getByRole('listitem')).toHaveText([/attempt-2/, /attempt-1/]);
    await expect(item(2)).toBeVisible();
    await list.getByRole('button', { name: 'Dismiss all' }).click();
    await expect(list).toHaveCount(0);
    await expect(statusBar(page).getByRole('button', { name: /problem/ })).toHaveCount(0);

    // "Dismiss error" on the line removes that problem at once.
    await save.click();
    await expect(alert.locator('[title*="/attempt-4/"]')).toBeVisible();
    await alert.getByRole('button', { name: 'Dismiss error' }).click();
    await expect(alert).toHaveCount(0);
    await expect(statusBar(page).getByRole('button', { name: /problem/ })).toHaveCount(0);
  });
});

test.describe('messages', () => {
  test.use({ serviceWorkers: 'block' });

  test('"Model run finished." has one action, "Show result", and lies on nothing', async ({ page }) => {
    await page.goto('/#/radiology');
    await waitForViewer(page);
    await openCtAvm(page);
    await page.getByRole('tab', { name: 'Run' }).click();
    await addModelInReview(page, [example('threshold_seg.onnx'), example('threshold_seg.json')]);
    const run = page.getByRole('button', { name: 'Run model on this series' });
    await expect(run).toBeEnabled({ timeout: 30_000 });
    await run.click();
    // Leave Radiology while it runs: the message says where the result is.
    await railItem(page, 'Home').click();
    const message = statusBar(page).getByRole('status').filter({ hasText: 'Model run finished.' });
    await expect(message).toBeVisible({ timeout: 180_000 });
    await expect(message.getByRole('button')).toHaveText(['Show result', '']);
    await expectNothingFloatsOverWork(page, 'message on Home');
    await message.getByRole('button', { name: 'Show result' }).click();
    await expect(page).toHaveURL(/#\/review\/radiology\/export$/);
    await expect(page.getByRole('tab', { name: 'Export' })).toHaveAttribute('aria-selected', 'true');
    await expect(message).toHaveCount(0);
  });

  test('a message too long for the bar is cut, and "Show all" gives the whole of it', async ({ page }) => {
    await page.setViewportSize({ width: 700, height: 520 });
    // The last session ended without shutting down: the app says so once.
    await page.addInitScript(() => {
      if (sessionStorage.getItem('seeded')) return;
      sessionStorage.setItem('seeded', '1');
      const now = Date.now();
      localStorage.setItem(
        'tamias-live-sessions',
        JSON.stringify({ crashed: { startedAt: now - 600_000, lastBeat: now - 40_000, state: 'active', route: '/home', appVersion: 'test' } })
      );
    });
    await page.goto('/');
    const text = 'TAMIAS closed unexpectedly last time. The crash report is in Settings, under Crash reports.';
    const message = statusBar(page).getByRole('status').filter({ hasText: 'TAMIAS closed unexpectedly' });
    await expect(message).toBeVisible({ timeout: 15_000 });
    await expectNothingFloatsOverWork(page, 'long message, narrow window');
    await message.getByRole('button', { name: 'Show all' }).click();
    const dialog = page.getByRole('dialog', { name: 'Message' });
    await expect(dialog.getByText(text, { exact: true })).toBeVisible();
    // Open, it does not time out.
    await page.waitForTimeout(6_000);
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(message.getByRole('button', { name: 'Show all' })).toBeFocused();
    await message.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await expect(message).toHaveCount(0);
  });

  test('where models run is said in plain words, with the detail in the tooltip', async ({ page }) => {
    await page.goto('/');
    const item = statusBar(page).getByText(/^Runs on this computer's (CPU|graphics card)/);
    await expect(item).toBeVisible({ timeout: 30_000 });
    await expect(statusBar(page).getByText('WASM', { exact: true })).toHaveCount(0);
    await expect(statusBar(page).getByText(/^CPU \d+ threads?$/)).toHaveCount(0);
    await expect(statusBar(page).locator('[title*="CPU thread"]')).toHaveCount(1);
  });
});

test.describe('offline use', () => {
  test('the item is never "ready" before the viewer and model runtime are saved, and agrees with Settings › Storage', async ({ page }) => {
    test.setTimeout(300_000);
    await page.goto('/');
    const item = statusBar(page).locator('[data-status-item="offline"]');
    await expect(item).toHaveText('Offline use: app only', { timeout: 90_000 });
    // A link in the normal tab order, named by what it says (B-07).
    await expect(item).toHaveRole('link');
    await expect(item).toHaveAccessibleName('Offline use: app only');
    const help = (await item.getAttribute('title'))!;
    expect(help).toMatch(/^Available offline: viewer (not yet|partly), model runtime not yet, foundation model runtime not yet\. See Settings › Storage\.$/);
    // The old card said "Ready to work offline" here, and went away after 6 s. This stays.
    await expect(page.getByText('Ready to work offline')).toHaveCount(0);
    await page.waitForTimeout(7_000);
    await expect(item).toHaveText('Offline use: app only');

    // It goes to Settings › Storage, on the Offline use row, which says the same.
    await item.click();
    await expect(page).toHaveURL(/#\/settings\/storage$/);
    const row = page.locator('#setting-offline');
    await expect(row).toBeFocused();
    const line = page.getByTestId('offline-status');
    await expect(line).toContainText('model runtime not yet');
    // The same words, from the same check (the cache may have grown since the item was first read).
    await expect
      .poll(async () => ((await item.getAttribute('title')) ?? '').startsWith((await line.innerText()).trim()))
      .toBe(true);

    // Save the rest. The item changes by itself, is said once, and only now reads "ready".
    await row.getByRole('button', { name: 'Make available offline' }).click();
    await expect(line).toHaveText('Available offline: viewer yes, model runtime yes, foundation model runtime yes', { timeout: 240_000 });
    await expect(item).toHaveText('Offline use: ready');
    await expect(statusBar(page).getByRole('status')).toContainText('Offline use: ready');
    await expectNothingFloatsOverWork(page, 'offline use ready');
  });
});

test.describe('storage that cannot save (a private window, simulated)', () => {
  test.use({ serviceWorkers: 'block' });

  const NOTICE = 'This window cannot save files. Models and results are lost when you close it.';

  /** What Safari does in a private window: the file system refuses and IndexedDB refuses Blob writes. */
  async function blockStorage(page: Page): Promise<void> {
    await page.addInitScript(() => {
      const unknown = () => new DOMException('The operation failed for an unknown transient reason (e.g. out of memory).', 'UnknownError');
      if (typeof StorageManager !== 'undefined') StorageManager.prototype.getDirectory = () => Promise.reject(unknown());
      if (typeof IDBObjectStore !== 'undefined') {
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
          if (value instanceof Blob) throw unknown();
          return put.call(this, value, key);
        };
      }
    });
  }

  test('the strip is part of the first frame, has a warning icon, and leaves "Not saving" in the status bar', async ({ page }) => {
    await blockStorage(page);
    // Was the strip there when the shell first appeared? (Before, it arrived later and pushed the page down 33 px.)
    await page.addInitScript(() => {
      const w = window as unknown as { __stripAtFirstFrame?: boolean };
      const seen = new MutationObserver(() => {
        if (!document.querySelector('footer[aria-label="Status"]')) return;
        w.__stripAtFirstFrame = !!document.querySelector('[role="status"][aria-label="Storage"]');
        seen.disconnect();
      });
      seen.observe(document, { childList: true, subtree: true });
    });
    await page.goto('/');
    const strip = page.getByRole('status', { name: 'Storage' });
    await expect(strip).toHaveText(NOTICE);
    expect(await page.evaluate(() => (window as unknown as { __stripAtFirstFrame?: boolean }).__stripAtFirstFrame)).toBe(true);
    await expect(strip.locator('svg').first()).toBeVisible();
    // A warning tone, not the top bar's colours.
    const colours = await page.evaluate(() => {
      const bg = (el: Element | null) => (el ? getComputedStyle(el).backgroundColor : '');
      return { strip: bg(document.querySelector('[aria-label="Storage"]')), top: bg(document.querySelector('header')) };
    });
    expect(colours.strip).not.toBe(colours.top);
    await expectNothingFloatsOverWork(page, 'storage strip on Home');
    await railItem(page, 'Review').click();
    await expectNothingFloatsOverWork(page, 'storage strip in Review');

    await expect(statusBar(page).getByRole('button', { name: 'Not saving' })).toHaveCount(0);
    await strip.getByRole('button', { name: 'Dismiss' }).click();
    await expect(strip).toHaveCount(0);
    // The state stays visible.
    const item = statusBar(page).getByRole('button', { name: 'Not saving' });
    await expect(item).toBeVisible();
    await item.click();
    const dialog = page.getByRole('dialog', { name: 'Not saving' });
    await expect(dialog).toContainText(NOTICE);
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(item).toBeFocused();
    await expectNothingFloatsOverWork(page, 'Not saving item');
  });
});

test.describe('the desktop app with an update waiting (the updater is stubbed)', () => {
  test.use({ serviceWorkers: 'block' });

  test('"Update ready" is a named button; its dialog has the short version, what restarting does, the full notes and one way out', async ({ page }) => {
    await stubDesktopUpdate(page);
    await page.goto('/');
    const item = statusBar(page).getByRole('button', { name: 'Update ready' });
    await expect(item).toBeVisible({ timeout: 60_000 });
    // Said once, politely; highlighted for a moment.
    await expect(statusBar(page).getByRole('status')).toContainText('Update ready.');
    await expect(item).toHaveAttribute('aria-haspopup', 'dialog');
    await expect(item).toHaveAttribute('aria-expanded', 'false');
    // Nothing opened by itself, and nothing is removed on a clock (the old card for "offline" left after 6 s).
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.waitForTimeout(7_000);
    await expect(item).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const layout = await noticeLayout(page);
    expect(layout.problems).toEqual([]);
    expect(layout.fixed).toEqual([]);

    // Keyboard: Enter opens it, focus moves into the dialog.
    await item.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'TAMIAS 0.16.0-rc.1 is ready to install' });
    await expect(dialog).toBeFocused();
    await expect(item).toHaveAttribute('aria-expanded', 'true');
    // The full version string is the title's tooltip.
    await expect(dialog.getByRole('heading')).toHaveAttribute('title', 'TAMIAS 0.16.0-rc.1+build.20261213');
    await expect(dialog).toContainText('Restarting closes the open study. Unsaved results are lost.');
    // The notes are behind "What changed", whole.
    const notes = dialog.getByText('the first start after the update takes longer than usual while they are unpacked.');
    await expect(notes).toBeHidden();
    await dialog.getByText('What changed', { exact: true }).click();
    await expect(notes).toBeVisible();
    await expect(dialog).toContainText('• Faster first paint');
    // One primary action and one way out.
    await expect(dialog.getByRole('button')).toHaveText(['Restart to update', 'Not now']);

    // Esc closes it and returns focus; so does "Not now". The item stays.
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(item).toBeFocused();
    await item.click();
    await dialog.getByRole('button', { name: 'Not now' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(item).toBeFocused();
    await expect(item).toBeVisible();

    // Pressing outside closes it too.
    await item.click();
    await expect(dialog).toBeVisible();
    await page.getByRole('main', { name: 'Home' }).click({ position: { x: 5, y: 5 } });
    await expect(dialog).toHaveCount(0);
  });

  test('the item is reached by Tab in the status bar, before the page ends', async ({ page }) => {
    await stubDesktopUpdate(page);
    await page.goto('/#/library/models');
    const item = statusBar(page).getByRole('button', { name: 'Update ready' });
    await expect(item).toBeVisible({ timeout: 60_000 });
    // From the last control of the page, the next stop is the status bar's item.
    await page.getByRole('main').last().evaluate((main) => {
      const all = Array.from(main.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input, select, [tabindex="0"]')).filter(
        (el) => el.getClientRects().length > 0
      );
      all[all.length - 1]?.focus();
    });
    await page.keyboard.press('Tab');
    await expect(item).toBeFocused();
  });
});

test('Pathology: nothing fixed lies on the whole-slide viewer, with the panel collapsed and an update waiting', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  await stubDesktopUpdate(page);
  await page.goto('/#/review/pathology/open');
  await expect(page.locator('section[aria-label="Whole-slide viewer"]')).toBeVisible();
  await expect(statusBar(page).getByRole('button', { name: 'Update ready' })).toBeVisible({ timeout: 60_000 });
  await railItem(page, 'Review').click();
  await expect(railItem(page, 'Review')).toHaveAttribute('aria-expanded', 'false');
  const layout = await expectNothingFloatsOverWork(page, 'pathology, panel collapsed');
  expect(layout.viewer).not.toBeNull();
  await context.close();
});

test('the layout rule itself catches a card laid on the viewer', async ({ page }) => {
  // The check must be able to fail: put the old bottom-left card back by hand.
  await page.goto('/#/radiology');
  await expect(page.locator('#viewer')).toBeVisible();
  await railItem(page, 'Review').click();
  expect((await noticeLayout(page)).problems).toEqual([]);
  await page.evaluate(() => {
    const card = document.createElement('div');
    card.setAttribute('role', 'status');
    card.textContent = 'Ready to work offline';
    card.style.cssText = 'position:fixed;bottom:32px;left:72px;width:288px;height:98px;z-index:50;background:#223';
    document.body.appendChild(card);
  });
  const { problems } = await noticeLayout(page);
  expect(problems).toContain('fixed <div> "Ready to work offline" lies on the viewer');
});

test.describe('first visit', () => {
  test('nothing is laid over the page, and the status bar items are named', async ({ page }) => {
    await page.goto('/');
    await expect(statusBar(page).getByRole('link', { name: 'Offline use: app only' })).toBeVisible({ timeout: 90_000 });
    const layout = await expectNothingFloatsOverWork(page, 'first visit');
    expect(layout.fixed).toEqual([]);
    // The polite live region is one element, always there; no alert without an error.
    await expect(statusBar(page).getByRole('status')).toHaveCount(1);
    await expect(page.getByRole('alert')).toHaveCount(0);
    // A file dropped on the dropzone that is not an image: the error is one line in the bar.
    await railItem(page, 'Review').click();
    await waitForViewer(page);
    const name = 'PATIENT_0000123456_ABDOMEN_PELVIS_W_CONTRAST_PORTAL_VENOUS_PHASE_2.5MM_AXIAL_RECON_series_0000000042.nii.gz';
    await dropFiles(page.getByTestId('image-dropzone'), [{ name, base64: Buffer.from('this is not an image at all').toString('base64') }]);
    const alert = page.getByRole('alert', { name: 'Errors' });
    await expect(alert).toBeVisible({ timeout: 30_000 });
    await expect(alert).toContainText('(PATIENT_0000123456_ABDO…eries_0000000042.nii.gz:');
    await expectNothingFloatsOverWork(page, 'long file name error');
  });
});
