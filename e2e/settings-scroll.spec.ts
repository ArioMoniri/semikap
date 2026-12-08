import { expect, test } from '@playwright/test';

/**
 * #58: Settings nav links scroll only the settings content. A visually hidden
 * file input used to sit against the page below the fold, so the document
 * was taller than the viewport and the jump scrolled the whole shell. Each
 * link opens its group's screen with its page in view (UX spec §3.6).
 */
test('Settings nav links never scroll the document; the top bar stays in view', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 640 });
  await page.goto('/#/settings');
  const nav = page.getByRole('navigation', { name: 'Settings sections' });
  const links = nav.getByRole('link');
  await expect(links.first()).toBeVisible();
  const n = await links.count();
  expect(n).toBeGreaterThan(8);
  const doc = () =>
    page.evaluate(() => ({
      scrollY: window.scrollY,
      overflow: document.documentElement.scrollHeight - window.innerHeight,
      headerTop: document.querySelector('header')!.getBoundingClientRect().top,
    }));
  expect(await doc()).toEqual({ scrollY: 0, overflow: 0, headerTop: 0 });

  const scroller = page.locator('[data-settings-scroller]');
  let moved = false;
  for (let i = 0; i < n; i++) {
    const link = links.nth(i);
    const place = ((await link.getAttribute('href')) ?? '').replace('#/settings/', '');
    await link.click();
    await expect(page).toHaveURL(new RegExp(`#/settings/${place}$`));
    await expect(link).toHaveAttribute('aria-current', 'page');
    // The section is in view (or the content is scrolled to its end).
    await expect
      .poll(() =>
        page.evaluate((sid) => {
          const s = document.getElementById(sid)!.getBoundingClientRect().top;
          return s < window.innerHeight;
        }, `settings-${place}`),
      )
      .toBe(true);
    expect(await doc(), `after "${await link.textContent()}"`).toEqual({ scrollY: 0, overflow: 0, headerTop: 0 });
    await expect(page.locator('header')).toBeInViewport();
    if ((await scroller.evaluate((el) => el.scrollTop)) > 0) moved = true;
  }
  // Only the settings scroll container moved.
  expect(moved).toBe(true);
});
