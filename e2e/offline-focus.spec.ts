import { expect, test, type Page } from '@playwright/test';

/**
 * Settings › Storage › Offline use, from the keyboard: "Make available
 * offline" and Stop replace each other, so focus moves from the one that goes
 * to the one that comes, never to the page body.
 */

/** The service worker has installed (precache done) and controls the page. */
async function serviceWorkerInControl(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)), {
      timeout: 60_000,
    })
    .toBe(true);
}

test('Make available offline and Stop hand focus to each other', async ({ page, context }) => {
  await page.goto('/#/settings/storage');
  await serviceWorkerInControl(page);
  // Slow the viewer files down, so Stop is still there to press.
  await context.route('**/ohif/**', async (route) => {
    await new Promise((r) => setTimeout(r, 1_500));
    await route.continue().catch(() => undefined);
  });
  const row = page.locator('#setting-offline');
  const start = row.getByRole('button', { name: 'Make available offline' });
  await start.focus();
  await page.keyboard.press('Enter');
  const stop = row.getByRole('button', { name: 'Stop' });
  await expect(stop).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(row.getByRole('alert')).toContainText('Stopped.');
  await expect(start).toBeFocused();
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
  await context.unrouteAll({ behavior: 'ignoreErrors' });
});

test('Stop gets the focus even when the demo list loads while the download is being prepared', async ({ page, context }) => {
  // Under load (CI), the demo list beside "Make available offline" can arrive just after the button was
  // pressed: the list puts the button in its own row, a new element, and the focus fell to the page.
  // Hold the list (it reads the browser's private folder) and the free-space estimate to force that order.
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    let openDir: () => void = () => undefined;
    let estimate: () => void = () => undefined;
    w.__dirGate = new Promise<void>((r) => (openDir = r));
    w.__estimateGate = new Promise<void>((r) => (estimate = r));
    w.__openDir = () => openDir();
    w.__estimate = () => estimate();
    w.__holdEstimate = false;
    const proto = StorageManager.prototype as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    const getDirectory = proto.getDirectory!;
    const est = proto.estimate!;
    proto.getDirectory = async function (this: unknown, ...a: unknown[]) {
      await (w.__dirGate as Promise<void>);
      return getDirectory.apply(this, a);
    };
    proto.estimate = async function (this: unknown, ...a: unknown[]) {
      if (w.__holdEstimate) await (w.__estimateGate as Promise<void>);
      return est.apply(this, a);
    };
  });
  await page.goto('/#/settings/storage');
  await serviceWorkerInControl(page);
  await context.route('**/ohif/**', async (route) => {
    await new Promise((r) => setTimeout(r, 1_500));
    await route.continue().catch(() => undefined);
  });
  const row = page.locator('#setting-offline');
  const start = row.getByRole('button', { name: 'Make available offline' });
  await expect(start).toBeVisible();
  await expect(row.getByTestId('demo-pack')).toHaveCount(0);
  await page.evaluate(() => ((window as unknown as Record<string, unknown>).__holdEstimate = true));
  await start.focus();
  await page.keyboard.press('Enter');
  // The demo list arrives while the download is being prepared.
  await page.evaluate(() => ((window as unknown as Record<string, () => void>).__openDir)());
  await expect(row.getByTestId('demo-pack')).toBeVisible();
  await page.evaluate(() => ((window as unknown as Record<string, () => void>).__estimate)());
  const stop = row.getByRole('button', { name: 'Stop' });
  await expect(stop).toBeFocused();
  await context.unrouteAll({ behavior: 'ignoreErrors' });
});

test('the focus stays on "Make available offline" when the demo list next to it arrives', async ({ page }) => {
  // Hold the demo list (it reads the browser's private folder) until the button has the focus.
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    let openDir: () => void = () => undefined;
    w.__dirGate = new Promise<void>((r) => (openDir = r));
    w.__openDir = () => openDir();
    const proto = StorageManager.prototype as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    const getDirectory = proto.getDirectory!;
    proto.getDirectory = async function (this: unknown, ...a: unknown[]) {
      await (w.__dirGate as Promise<void>);
      return getDirectory.apply(this, a);
    };
  });
  await page.goto('/#/settings/storage');
  await serviceWorkerInControl(page);
  const row = page.locator('#setting-offline');
  const start = row.getByRole('button', { name: 'Make available offline' });
  await expect(start).toBeVisible();
  await expect(row.getByTestId('demo-pack')).toHaveCount(0);
  await start.focus();
  await page.evaluate(() => ((window as unknown as Record<string, () => void>).__openDir)());
  await expect(row.getByTestId('demo-pack')).toBeVisible();
  await expect(start).toBeFocused();
});
