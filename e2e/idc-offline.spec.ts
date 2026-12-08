import { expect, test } from '@playwright/test';
import { waitForViewer } from './fixtures/ohif';

/**
 * "The only network requests are downloads you start" (Settings › Privacy):
 * opening Radiology › Data › Public archive (IDC) must not reach IDC. The
 * proxy check and the collection list wait for the first search or
 * "List collections".
 */
test('opening the IDC sub-tab makes no request to another origin until the user asks', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const external: string[] = [];
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (/^https?:/.test(url) && new URL(url).origin !== origin) {
      external.push(url);
      return route.abort();
    }
    return route.continue();
  });
  await page.goto('/#/radiology');
  await waitForViewer(page);
  const before = external.length;
  await page.getByRole('radio', { name: 'Public archive (IDC)' }).click();
  await expect(page.getByRole('heading', { name: 'Search the public archive (IDC)' })).toBeVisible();
  await expect(page.getByText('Image proxy checked when you search')).toBeVisible();
  // Give a mount-time fetch every chance to show up.
  await page.waitForTimeout(1500);
  expect(external.slice(before)).toEqual([]);

  // The first explicit action goes online, and only then.
  await page.getByRole('button', { name: 'List collections' }).click();
  await expect.poll(() => external.slice(before).length).toBeGreaterThan(0);
  expect(external.slice(before).every((u) => /imaging\.datacommons\.cancer\.gov/.test(u))).toBe(true);
});
