import { expect, test } from '@playwright/test';
import { waitForViewer } from './fixtures/ohif';

/**
 * "The only network requests are downloads you start" (Settings › Privacy):
 * opening Review › Radiology › Open › Public archive (IDC) must not reach IDC. The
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

/**
 * #76: Home's "Search the public archive (IDC)" and the palette command of the
 * same name open Review › Radiology › Open on the IDC source with its first
 * field focused, and still reach no other host until the user asks.
 */
test('"Search the public archive (IDC)" opens the IDC source with its first field focused', async ({ page, baseURL }) => {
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
  const idc = page.getByRole('radio', { name: 'Public archive (IDC)' });
  const collection = page.getByRole('combobox', { name: 'Collection' });

  // From Home.
  await page.goto('/#/home');
  // On Home the link is under "More tasks" (#140).
  await page.getByRole('main', { name: 'Home' }).getByRole('button', { name: 'More tasks', exact: true }).click();
  await page.getByRole('main', { name: 'Home' }).getByRole('button', { name: 'Search the public archive (IDC)', exact: true }).click();
  await expect(page).toHaveURL(/#\/review\/radiology\/open$/);
  await expect(idc).toHaveAttribute('aria-checked', 'true');
  await expect(collection).toBeFocused();

  // From the palette, after switching to another source.
  await page.getByRole('radio', { name: 'Local' }).click();
  await page.keyboard.press('Control+K');
  await page.getByRole('combobox', { name: 'Search or run a command' }).fill('public archive');
  await page.keyboard.press('Enter');
  await expect(idc).toHaveAttribute('aria-checked', 'true');
  await expect(collection).toBeFocused();

  await page.waitForTimeout(1500);
  expect(external).toEqual([]);
});

/** `#/radiology/idc` (and `#/review/radiology/idc`) open Open on the IDC source, still offline. */
test('links to Radiology › idc open the public archive source without a request', async ({ page, baseURL }) => {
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
  const idc = page.getByRole('radio', { name: 'Public archive (IDC)' });

  // On load, with Radiology the first page shown.
  await page.goto('/#/radiology/idc');
  await expect(page).toHaveURL(/#\/review\/radiology\/open$/);
  await expect(idc).toHaveAttribute('aria-checked', 'true');

  // From another source, by a link in the address bar.
  await page.getByRole('radio', { name: 'Local' }).click();
  await page.evaluate(() => (window.location.hash = '#/review/radiology/idc'));
  await expect(page).toHaveURL(/#\/review\/radiology\/open$/);
  await expect(idc).toHaveAttribute('aria-checked', 'true');

  // Before Radiology was ever shown.
  await page.goto('/#/home');
  await page.reload();
  await expect(page.getByRole('main', { name: 'Home' })).toBeVisible();
  await page.evaluate(() => (window.location.hash = '#/radiology/idc'));
  await expect(page).toHaveURL(/#\/review\/radiology\/open$/);
  await expect(idc).toHaveAttribute('aria-checked', 'true');

  await page.waitForTimeout(1500);
  expect(external).toEqual([]);
});
