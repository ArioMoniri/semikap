import { expect, test, type Page } from '@playwright/test';
import { EXAMPLE_CT } from './fixtures/example-ct';

/**
 * Radiology and its viewer mount on first use (#160). With Data Saver on the
 * browser asks for less data, so the app does not pre-warm the viewer while
 * Home is open: these open the real example CT from Home and from the
 * palette before Review was ever shown or the viewer ever requested.
 */

const study = (page: Page) => page.getByRole('status', { name: 'Study' });

async function homeWithoutViewer(page: Page): Promise<string[]> {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } });
  });
  const viewer: string[] = [];
  page.on('request', (r) => {
    if (new URL(r.url()).pathname.startsWith('/ohif/')) viewer.push(r.url());
  });
  await page.goto('/');
  await expect(page.getByRole('main', { name: 'Home' }).getByRole('heading', { level: 1 })).toBeVisible();
  // Past the point where the pre-warm would have started: still no viewer.
  await page.waitForTimeout(3000);
  expect(viewer).toEqual([]);
  await expect(page.locator('iframe[title="OHIF viewer"]')).toHaveCount(0);
  return viewer;
}

test('Home › CT scan opens the example before the viewer was ever loaded', async ({ page }) => {
  const viewer = await homeWithoutViewer(page);
  await page.getByRole('region', { name: 'Get started' }).getByTestId('home-example-ct').click();
  await expect(page.getByRole('main', { name: 'Radiology' })).toBeVisible();
  await expect(study(page)).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
  expect(viewer.length).toBeGreaterThan(0);
});

test('the palette opens the example before the viewer was ever loaded', async ({ page }) => {
  await homeWithoutViewer(page);
  await page.keyboard.press('Control+K');
  const field = page.getByRole('dialog', { name: 'Command palette' }).getByRole('combobox', { name: 'Search or run a command' });
  await expect(field).toBeFocused();
  await field.fill('Open the example CT');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main', { name: 'Radiology' })).toBeVisible();
  await expect(study(page)).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
});

test('the rail shows Review, and the viewer starts then', async ({ page }) => {
  await homeWithoutViewer(page);
  await page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Review', exact: true }).click();
  await expect(page.getByRole('main', { name: 'Radiology' })).toBeVisible();
  await expect(page.locator('iframe[title="OHIF viewer"]')).toHaveCount(1);
});

/**
 * A command that lands while Radiology is mounting (CI on #216): its code
 * has loaded and it has rendered, but its effects have not run yet. The
 * request must still reach it. The pre-warm's chunk is held back, then
 * released with the palette open; the moment Radiology is in the page, the
 * command runs.
 */
for (const [command, query, source] of [
  ['See all radiology examples', 'radiology examples', 'Examples'],
  ['Search the public archive (IDC)', 'public archive', 'Public archive (IDC)'],
] as const) {
  test(`"${command}" from the palette while Radiology is mounting shows ${source}`, async ({ page }) => {
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    await page.route(/\/assets\/RadiologyWorkspace-[\w-]+\.js$/, async (route) => {
      await held;
      await route.continue();
    });
    await page.goto('/#/evaluate/leaderboard');
    await expect(page.getByRole('heading', { level: 1, name: 'Leaderboard' })).toBeVisible();
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    const field = palette.getByRole('combobox', { name: 'Search or run a command' });
    await expect(async () => {
      if (!(await palette.isVisible())) await page.keyboard.press('Control+K');
      await expect(field).toBeFocused({ timeout: 1000 });
    }).toPass();
    await field.fill(query);
    await expect(palette.getByRole('option', { selected: true })).toContainText(command);
    // Enter, run from the task that put Radiology in the page (before its effects).
    await page.evaluate(() => {
      const seen = new MutationObserver(() => {
        if (!document.querySelector('main[data-view="radiology"]')) return;
        seen.disconnect();
        const input = document.querySelector<HTMLInputElement>('[role="dialog"] [role="combobox"]')!;
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        (window as unknown as { __ranWhileMounting: boolean }).__ranWhileMounting = true;
      });
      seen.observe(document, { childList: true, subtree: true });
    });
    release();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __ranWhileMounting?: boolean }).__ranWhileMounting)).toBe(true);
    await expect(page.getByRole('main', { name: 'Radiology' })).toBeVisible();
    await expect(page.getByRole('radio', { name: source })).toBeChecked();
  });
}

test('with Data Saver, Settings says when the viewer is saved, and after "Make available offline" the example opens offline from Home', async ({
  page,
  context,
}) => {
  test.setTimeout(400_000);
  await homeWithoutViewer(page);
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)), { timeout: 60_000 })
    .toBe(true);
  await page.goto('/#/settings/storage');
  const row = page.locator('#setting-offline');
  await expect(row.getByTestId('offline-data-saver')).toHaveText(
    'Data Saver is on, so the viewer is not downloaded in the background. It is saved for offline use when you choose Make available offline, or the first time you open Review while online.'
  );
  await row.getByRole('button', { name: 'Make available offline' }).click();
  await expect(row.getByTestId('offline-status')).toHaveText('Available offline: viewer yes, model runtime yes, foundation model runtime yes', {
    timeout: 240_000,
  });
  await expect(row.getByTestId('offline-data-saver')).toHaveCount(0);

  await context.setOffline(true);
  try {
    await page.goto('/#/home');
    await page.reload();
    await page.getByRole('region', { name: 'Get started' }).getByTestId('home-example-ct').click();
    await expect(page.getByRole('main', { name: 'Radiology' })).toBeVisible();
    await expect(study(page)).toContainText(EXAMPLE_CT.fileName, { timeout: 120_000 });
  } finally {
    await context.setOffline(false);
  }
});

test('without Data Saver, Settings › Storage says nothing about it', async ({ page }) => {
  await page.goto('/#/settings/storage');
  const row = page.locator('#setting-offline');
  await expect(row.getByTestId('offline-status')).toBeVisible();
  await expect(row.getByRole('button', { name: 'Make available offline' })).toBeVisible();
  await expect(row.getByTestId('offline-data-saver')).toHaveCount(0);
  await expect(row).not.toContainText('Data Saver');
});
