import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';

/**
 * The shell: every workspace is reachable by mouse and by keyboard, nothing
 * logs a console error, and (with UPDATE_SCREENSHOTS=1) the README
 * screenshots in docs/assets/screenshots/ are regenerated.
 */

const VIEWPORT = { width: 1440, height: 900 };
test.use({ viewport: VIEWPORT });

type View = 'radiology' | 'pathology' | 'benchmark' | 'models' | 'settings';

const VIEWS: ReadonlyArray<{ id: View; label: string; key: string }> = [
  { id: 'radiology', label: 'Radiology', key: 'Alt+1' },
  { id: 'pathology', label: 'Pathology', key: 'Alt+2' },
  { id: 'benchmark', label: 'Benchmark', key: 'Alt+3' },
  { id: 'models', label: 'Models', key: 'Alt+4' },
  { id: 'settings', label: 'Settings', key: 'Alt+0' },
];

/** Resolves when the given view is the one on screen. */
async function expectView(page: Page, view: View): Promise<void> {
  switch (view) {
    case 'radiology':
      await expect(page.getByRole('main', { name: 'Radiology' })).toBeVisible();
      await expect(page.getByRole('region', { name: 'Image viewer' })).toBeVisible();
      break;
    case 'pathology':
      await expect(page.getByRole('region', { name: 'Whole-slide viewer' })).toBeVisible();
      break;
    case 'benchmark':
      await expect(page.getByRole('main', { name: 'Benchmark' })).toBeVisible();
      await expect(page.getByRole('heading', { level: 1, name: 'Score cases' })).toBeVisible();
      break;
    case 'models':
      await expect(page.getByRole('main', { name: 'Models' })).toBeVisible();
      await expect(page.getByRole('heading', { level: 1, name: 'Task models' })).toBeVisible();
      break;
    case 'settings':
      await expect(page.getByRole('main', { name: 'Settings' })).toBeVisible();
      await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
      break;
  }
  if (view !== 'radiology') await expect(page.getByRole('main', { name: 'Radiology' })).toBeHidden();
}

/** Collects console errors and uncaught exceptions. */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  return errors;
}

const rail = (page: Page) => page.getByRole('navigation', { name: 'Workspaces' });

test('every workspace is reachable with the mouse', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/');
  await expectView(page, 'radiology');
  for (const v of [...VIEWS.slice(1), VIEWS[0]!]) {
    const button = rail(page).getByRole('button', { name: v.label, exact: true });
    await button.click();
    await expectView(page, v.id);
    if (v.id !== 'settings') await expect(button).toHaveAttribute('aria-current', 'page');
  }
  // Settings toggles back to the workspace it was opened from.
  await rail(page).getByRole('button', { name: 'Benchmark', exact: true }).click();
  await rail(page).getByRole('button', { name: 'Settings', exact: true }).click();
  await expectView(page, 'settings');
  await page.getByRole('button', { name: 'Exit settings' }).click();
  await expectView(page, 'benchmark');
  expect(errors).toEqual([]);
});

test('every workspace is reachable with the keyboard', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/');
  await expectView(page, 'radiology');

  // Alt+digit shortcuts.
  for (const v of VIEWS.slice(1)) {
    await page.keyboard.press(v.key);
    await expectView(page, v.id);
  }
  await page.keyboard.press('Alt+1');
  await expectView(page, 'radiology');

  // Tab reaches the rail; arrow keys move along it; Enter opens.
  const first = rail(page).getByRole('button', { name: 'Radiology', exact: true });
  for (let i = 0; i < 40 && !(await first.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press('Tab');
  }
  await expect(first).toBeFocused();
  for (const v of VIEWS.slice(1)) {
    await page.keyboard.press('ArrowDown');
    const button = rail(page).getByRole('button', { name: v.label, exact: true });
    await expect(button).toBeFocused();
    await page.keyboard.press('Enter');
    await expectView(page, v.id);
    await button.focus();
  }
  // The focus ring is visible on the focused rail button.
  const outline = await rail(page)
    .getByRole('button', { name: 'Settings', exact: true })
    .evaluate((el) => getComputedStyle(el).outlineStyle);
  expect(outline).not.toBe('none');

  // The URL hash restores a view and its panel.
  await page.goto('/#/benchmark/leaderboard');
  await expect(page.getByRole('heading', { level: 1, name: 'Leaderboard' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('icon-only buttons have accessible names', async ({ page }) => {
  await page.goto('/');
  await expectView(page, 'radiology');
  const unnamed = await page.evaluate(() =>
    Array.from(document.querySelectorAll('button'))
      .filter((b) => b.offsetParent !== null)
      .filter((b) => !(b.getAttribute('aria-label') || b.textContent?.trim() || b.getAttribute('aria-labelledby')))
      .map((b) => b.outerHTML.slice(0, 120))
  );
  expect(unnamed).toEqual([]);
});

const MAX_PNG_BYTES = 600 * 1024;

async function shoot(browser: Browser, view: View, theme: 'dark' | 'light', dpr: number): Promise<Buffer> {
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: dpr, colorScheme: theme });
  await context.addInitScript((t) => localStorage.setItem('tamias-theme', t), theme);
  const page = await context.newPage();
  const errors = watchErrors(page);
  await page.goto(`/#/${view}`);
  await expectView(page, view);
  if (view === 'radiology' || view === 'settings') {
    // Radiology waits for OHIF; Settings shows the viewer's state in About.
    await page.goto('/#/radiology');
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('No study open', { timeout: 90_000 });
    if (view === 'settings') {
      await page.goto('/#/settings');
      await expectView(page, 'settings');
    }
  }
  // The service worker's "ready to work offline" note is not part of the view.
  const dismiss = page.getByRole('button', { name: 'Dismiss' });
  await dismiss.waitFor({ timeout: 4000 }).catch(() => undefined);
  if (await dismiss.isVisible()) await dismiss.click();
  await page.mouse.move(VIEWPORT.width - 1, VIEWPORT.height - 1);
  await page.waitForTimeout(300);
  const png = await page.screenshot({ animations: 'disabled', caret: 'hide' });
  expect(errors).toEqual([]);
  await context.close();
  return png;
}

test('workspace screenshots in both themes', async ({ browser }, testInfo) => {
  test.setTimeout(600_000);
  const update = process.env.UPDATE_SCREENSHOTS === '1';
  const dir = update ? join('docs', 'assets', 'screenshots') : testInfo.outputPath('screenshots');
  mkdirSync(dir, { recursive: true });
  for (const theme of ['dark', 'light'] as const) {
    for (const v of VIEWS) {
      let png = await shoot(browser, v.id, theme, 2);
      if (png.byteLength > MAX_PNG_BYTES) png = await shoot(browser, v.id, theme, 1.5);
      const file = join(dir, `${v.id}-${theme}.png`);
      await testInfo.attach(`${v.id}-${theme}`, { body: png, contentType: 'image/png' });
      if (update) writeFileSync(file, png);
    }
  }
});
