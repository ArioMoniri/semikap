import { expect, test } from '@playwright/test';

test('app shell boots without console errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await expect(page.locator('body')).toContainText(/TAMIAS/i);
  expect(errors).toEqual([]);
});
