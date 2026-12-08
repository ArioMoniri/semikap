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
