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
