import { expect, test } from '@playwright/test';

/**
 * #58: Settings nav links scroll only the settings content. A visually hidden
 * file input used to sit against the page below the fold, so the document
 * was taller than the viewport and the jump scrolled the whole shell.
 */
test('Settings nav links never scroll the document; the top bar stays in view', async ({ page }) => {
  await page.goto('/#/settings');
  const nav = page.getByRole('navigation', { name: 'Settings sections' });
  const links = nav.getByRole('link');
  await expect(links.first()).toBeVisible();
  const n = await links.count();
  expect(n).toBeGreaterThan(3);
  const doc = () =>
    page.evaluate(() => ({
      scrollY: window.scrollY,
      overflow: document.documentElement.scrollHeight - window.innerHeight,
      headerTop: document.querySelector('header')!.getBoundingClientRect().top,
    }));
  expect(await doc()).toEqual({ scrollY: 0, overflow: 0, headerTop: 0 });

  const scroller = page.locator('main[data-view="settings"] .overflow-y-auto').first();
  let moved = false;
  for (let i = 0; i < n; i++) {
    const link = links.nth(i);
    const id = ((await link.getAttribute('href')) ?? '').slice(1);
    await link.click();
    // The section is at the top of the settings content (or the content is scrolled to its end).
    await expect
      .poll(() =>
        page.evaluate((sid) => {
          const s = document.getElementById(sid)!.getBoundingClientRect().top;
          return s < window.innerHeight;
        }, id),
      )
      .toBe(true);
    expect(await doc(), `after "${await link.textContent()}"`).toEqual({ scrollY: 0, overflow: 0, headerTop: 0 });
    await expect(page.locator('header')).toBeInViewport();
    if ((await scroller.evaluate((el) => el.scrollTop)) > 0) moved = true;
  }
  // Only the settings scroll container moved.
  expect(moved).toBe(true);
});
