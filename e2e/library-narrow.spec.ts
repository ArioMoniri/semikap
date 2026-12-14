import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * Library, Evaluate and Monitor on a narrow window (a phone held upright,
 * 390 px). The section list (240 px) and Details (320 px) used to stay
 * fixed columns beside the page, leaving it about 70 px: they covered
 * "Add a model…" and the table. Below 1024 px the section list is a row on
 * top, the page has the full width, and Details comes under it.
 */

const PHONE = { width: 390, height: 844 };

const main = (page: Page, name: string) => page.getByRole('main', { name });

async function box(l: Locator) {
  const b = await l.boundingBox();
  if (!b) throw new Error('not laid out');
  return b;
}

async function noSidewaysScroll(l: Locator) {
  expect(await l.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
}

async function addExampleModels(page: Page) {
  await page.goto('/#/library/models');
  await main(page, 'Library').getByRole('button', { name: 'Add the example models' }).click();
  await expect(main(page, 'Library').getByTestId('library-row').first()).toBeVisible();
}

test.describe('a phone-sized window', () => {
  test.use({ viewport: PHONE });

  test('Library › Models: the section list is on top, the page has the width, Details comes under it', async ({ page }) => {
    await addExampleModels(page);
    const lib = main(page, 'Library');
    const nav = lib.getByRole('complementary', { name: 'Library navigation' });
    const table = lib.getByRole('table', { name: 'Models' });
    const details = lib.getByRole('complementary', { name: 'Details' });

    await lib.getByTestId('library-add').click({ trial: true }); // fails if anything covers it
    const n = await box(nav);
    const t = await box(table);
    const d = await box(details);
    const m = await box(lib);
    expect(n.y + n.height).toBeLessThanOrEqual(t.y + 1);
    expect(n.width).toBeGreaterThanOrEqual(m.width - 2);
    expect(t.width).toBeGreaterThan(300);
    expect(d.y).toBeGreaterThanOrEqual(t.y + t.height - 1);
    expect(d.width).toBeGreaterThanOrEqual(m.width - 2);
    await noSidewaysScroll(lib);

    // The sections stay one tap away, in a row.
    await nav.getByRole('button', { name: /^Datasets/ }).click();
    await expect(page).toHaveURL(/#\/library\/datasets/);
  });

  test('Monitor: the section list is a row on top and the page has the width', async ({ page }) => {
    await page.goto('/#/monitor');
    const mon = main(page, 'Monitor');
    const nav = mon.getByRole('complementary', { name: 'Monitor navigation' });
    const region = mon.getByRole('region').first();
    await expect(region).toBeVisible();
    const n = await box(nav);
    const r = await box(region);
    expect(n.y + n.height).toBeLessThanOrEqual(r.y + 1);
    expect(r.width).toBeGreaterThan(300);
    await noSidewaysScroll(mon);
  });
});

test('a wide window keeps the section list and Details beside the page', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await addExampleModels(page);
  const lib = main(page, 'Library');
  const n = await box(lib.getByRole('complementary', { name: 'Library navigation' }));
  const t = await box(lib.getByRole('table', { name: 'Models' }));
  const d = await box(lib.getByRole('complementary', { name: 'Details' }));
  expect(n.x + n.width).toBeLessThanOrEqual(t.x + 1);
  expect(d.x).toBeGreaterThanOrEqual(t.x + t.width - 1);
  expect(d.width).toBeLessThanOrEqual(330);
});
