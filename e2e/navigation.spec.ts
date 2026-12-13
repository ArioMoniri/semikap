import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';

/**
 * The shell: a first run lands on Home (PR 7); every workspace is reachable
 * by mouse and by keyboard, Back and Forward move between workspaces, focus lands in the workspace shown, the
 * OHIF viewer is never reloaded by a switch, nothing logs a console error,
 * and (with UPDATE_SCREENSHOTS=1) the README screenshots in
 * docs/assets/screenshots/ are regenerated.
 */

const VIEWPORT = { width: 1440, height: 900 };
test.use({ viewport: VIEWPORT });

type View = 'home' | 'radiology' | 'pathology' | 'evaluate' | 'monitor' | 'library' | 'settings';

/**
 * `label` is the rail item that shows the view. Radiology and Pathology are
 * Review's two viewers: one rail item (it opens the viewer used last), and the
 * breadcrumb switches between them (e2e/review.spec.ts).
 */
const VIEWS: ReadonlyArray<{ id: View; label: string; key: string }> = [
  { id: 'radiology', label: 'Review', key: 'Alt+Shift+1' },
  { id: 'pathology', label: 'Review', key: 'Alt+Shift+2' },
  { id: 'evaluate', label: 'Evaluate', key: 'Alt+Shift+3' },
  // Rail order; Monitor came after the first four, so it takes the next digit.
  { id: 'monitor', label: 'Monitor', key: 'Alt+Shift+5' },
  { id: 'library', label: 'Library', key: 'Alt+Shift+4' },
  { id: 'settings', label: 'Settings', key: 'Alt+Shift+0' },
];

/** Resolves when the given view is the one on screen. */
async function expectView(page: Page, view: View): Promise<void> {
  switch (view) {
    case 'home':
      await expect(page.getByRole('main', { name: 'Home' })).toBeVisible();
      await expect(page.getByRole('heading', { level: 1, name: 'What do you want to do?' })).toBeVisible();
      break;
    case 'radiology':
      await expect(page.getByRole('main', { name: 'Radiology' })).toBeVisible();
      await expect(page.getByRole('region', { name: 'Image viewer' })).toBeVisible();
      break;
    case 'pathology':
      await expect(page.getByRole('region', { name: 'Whole-slide viewer' })).toBeVisible();
      break;
    case 'evaluate':
      await expect(page.getByRole('main', { name: 'Evaluate' })).toBeVisible();
      await expect(page.getByRole('heading', { level: 1, name: 'Comparisons' })).toBeVisible();
      break;
    case 'monitor':
      await expect(page.getByRole('main', { name: 'Monitor' })).toBeVisible();
      await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
      break;
    case 'library':
      await expect(page.getByRole('main', { name: 'Library' })).toBeVisible();
      await expect(page.getByRole('heading', { level: 1, name: 'Models' })).toBeVisible();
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

/** Show a view with the mouse: its rail item, then for a Review viewer the breadcrumb switch. */
async function clickTo(page: Page, v: { id: View; label: string }): Promise<void> {
  const item = rail(page).getByRole('button', { name: v.label, exact: true });
  const review = v.id === 'radiology' || v.id === 'pathology';
  // Clicking the Review item while in Review would fold its left panel.
  if (!review || (await item.getAttribute('aria-current')) !== 'page') await item.click();
  if (!review) return;
  const viewer = v.id === 'radiology' ? 'Radiology' : 'Pathology';
  const crumb = page.getByRole('button', { name: /^Viewer: / });
  if ((await crumb.getAttribute('aria-label'))?.includes(viewer)) return;
  await crumb.click();
  await page.getByRole('menuitemradio', { name: new RegExp(`^${viewer}`) }).click();
}
const mainOf = (page: Page, view: View) => page.locator(`main[data-view="${view}"]`);

/** Waits until OHIF inside the iframe has started (the top bar reports it). */
async function waitForOhif(page: Page): Promise<void> {
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('No study open', { timeout: 90_000 });
}

test('every workspace is reachable with the mouse', async ({ page }) => {
  const errors = watchErrors(page);
  // A first run (no hash, nothing stored) lands on Home.
  await page.goto('/');
  await expectView(page, 'home');
  for (const v of [...VIEWS, { id: 'home' as const, label: 'Home' }]) {
    const button = rail(page).getByRole('button', { name: v.label, exact: true });
    await clickTo(page, v);
    await expectView(page, v.id);
    if (v.id !== 'settings') await expect(button).toHaveAttribute('aria-current', 'page');
  }
  // Settings toggles back to the workspace it was opened from.
  await rail(page).getByRole('button', { name: 'Evaluate', exact: true }).click();
  await rail(page).getByRole('button', { name: 'Settings', exact: true }).click();
  await expectView(page, 'settings');
  await page.getByRole('button', { name: 'Exit settings' }).click();
  await expectView(page, 'evaluate');
  expect(errors).toEqual([]);
});

test('every workspace is reachable with the keyboard', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/#/review/radiology');
  await expectView(page, 'radiology');

  // Alt+Shift+digit shortcuts; each moves focus into the workspace shown.
  for (const v of VIEWS.slice(1)) {
    await page.keyboard.press(v.key);
    await expectView(page, v.id);
    await expect(mainOf(page, v.id)).toBeFocused();
  }
  await page.keyboard.press('Alt+Shift+1');
  await expectView(page, 'radiology');
  await expect(mainOf(page, 'radiology')).toBeFocused();
  // Plain Alt+digit is left to the browser (tab switching on Linux and Windows).
  await page.keyboard.press('Alt+3');
  await expectView(page, 'radiology');

  // Tab reaches the rail; arrow keys move along it; Enter opens.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const first = rail(page).getByRole('button', { name: 'Review', exact: true });
  for (let i = 0; i < 40 && !(await first.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press('Tab');
  }
  await expect(first).toBeFocused();
  for (const v of VIEWS.slice(2)) {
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
  await page.goto('/#/evaluate/leaderboard');
  await expect(page.getByRole('heading', { level: 1, name: 'Leaderboard' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('the skip link is the first Tab stop and moves focus into the workspace', async ({ page }) => {
  await page.goto('/#/evaluate');
  await expectView(page, 'evaluate');
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await expect(skip).toBeFocused();
  await expect(skip).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(mainOf(page, 'evaluate')).toBeFocused();
});

test('Back and Forward move between workspaces and panels', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/');
  await expectView(page, 'home');
  await rail(page).getByRole('button', { name: 'Review', exact: true }).click();
  await expectView(page, 'radiology');
  await rail(page).getByRole('button', { name: 'Evaluate', exact: true }).click();
  await expectView(page, 'evaluate');
  await page
    .getByRole('navigation', { name: 'Evaluate' })
    .getByRole('button', { name: /^Leaderboard/ })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'Leaderboard' })).toBeVisible();
  await expect(page).toHaveURL(/#\/evaluate\/leaderboard$/);

  await page.goBack();
  await expect(page.getByRole('heading', { level: 1, name: 'Comparisons' })).toBeVisible();
  await page.goBack();
  await expectView(page, 'radiology');
  await page.goBack();
  await expectView(page, 'home');
  await page.goForward();
  await page.goForward();
  await expectView(page, 'evaluate');
  await page.goForward();
  await expect(page.getByRole('heading', { level: 1, name: 'Leaderboard' })).toBeVisible();

  // Settings is an entry too; Back leaves it.
  await rail(page).getByRole('button', { name: 'Settings', exact: true }).click();
  await expectView(page, 'settings');
  await expect(mainOf(page, 'settings')).toBeFocused();
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1, name: 'Leaderboard' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('aliases and unknown hashes are rewritten in place', async ({ page }) => {
  await page.goto('/#/evaluate/classification');
  await expect(page.getByRole('heading', { level: 1, name: 'Classification and detection' })).toBeVisible();
  await expect(page).toHaveURL(/#\/evaluate\/tasks$/);
  await page.goto('/#/nowhere/at-all');
  await expect(page).not.toHaveURL(/nowhere/);
});

test('an address change that lands while the app is still starting is kept', async ({ page }) => {
  // The address changes right after the shell's first frame is in the page and
  // before its effects have run (the moment a link opened at start-up lands in).
  // The app must show that address, not write its first one back over it.
  await page.addInitScript(() => {
    const seen = new MutationObserver(() => {
      if (!document.querySelector('#root > *')) return;
      seen.disconnect();
      window.location.hash = '#/library/models';
    });
    seen.observe(document, { childList: true, subtree: true });
  });
  await page.goto('/#/home');
  await expect(page.getByRole('main', { name: 'Library' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Models' })).toBeVisible();
  await expect(page).toHaveURL(/#\/library\/models$/);
});

test('old Benchmark and Models links open Evaluate and Library', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/#/benchmark/leaderboard');
  await expect(page.getByRole('main', { name: 'Evaluate' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Leaderboard' })).toBeVisible();
  await expect(page).toHaveURL(/#\/evaluate\/leaderboard$/);
  await expect(rail(page).getByRole('button', { name: 'Evaluate', exact: true })).toHaveAttribute('aria-current', 'page');

  await page.goto('/#/models');
  await expect(page.getByRole('main', { name: 'Library' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Models' })).toBeVisible();
  await expect(page).toHaveURL(/#\/library\/models$/);
  await expect(rail(page).getByRole('button', { name: 'Library', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(rail(page).getByRole('button', { name: 'Evaluate', exact: true })).not.toHaveAttribute('aria-current', 'page');
  expect(errors).toEqual([]);
});

test('navigation saved by an older version reopens under the new names', async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.setItem(
      'tamias.nav.v1',
      JSON.stringify({ view: 'models', lastWorkspace: 'models', panel: { benchmark: 'traces', models: 'foundation' } })
    );
  });
  await page.goto('/');
  await expect(page.getByRole('main', { name: 'Library' })).toBeVisible();
  // The Foundation page is now Library's Models list filtered to encoders and vision-language models.
  await expect(page).toHaveURL(/#\/library\/models\?kind=foundation$/);
  await rail(page).getByRole('button', { name: 'Evaluate', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Agent traces' })).toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('tamias.nav.v1') ?? '{}') as { view: string; panel: Record<string, unknown> });
  expect(saved.view).toBe('evaluate');
  expect(saved.panel).toMatchObject({ evaluate: 'traces', library: 'models' });
  expect(saved.panel).not.toHaveProperty('benchmark');
});

test('the Settings theme control follows the top-bar toggle', async ({ page }) => {
  await page.goto('/#/settings');
  await expectView(page, 'settings');
  const themes = page.getByRole('radiogroup', { name: 'Theme' });
  const dark = themes.getByRole('radio', { name: 'Dark' });
  const light = themes.getByRole('radio', { name: 'Light' });
  await dark.click();
  await expect(dark).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: 'Switch to light theme' }).click();
  await expect(light).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('html')).toHaveClass(/light/);
  await page.getByRole('button', { name: 'Switch to dark theme' }).click();
  await expect(dark).toHaveAttribute('aria-checked', 'true');
});

test('switching workspaces never reloads the OHIF viewer', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/#/radiology');
  await waitForOhif(page);
  const frame = page.locator('iframe[title="OHIF viewer"]');
  // A marker on the frame's window survives only if the frame is never
  // reloaded or remounted; the load counter catches a reload in place.
  await frame.evaluate((el: HTMLIFrameElement) => {
    (el.contentWindow as Window & { __tamiasProbe?: string }).__tamiasProbe = 'kept';
    (window as Window & { __ohifLoads?: number }).__ohifLoads = 0;
    el.addEventListener('load', () => {
      (window as Window & { __ohifLoads?: number }).__ohifLoads! += 1;
    });
  });
  const HOME = { id: 'home' as const, label: 'Home' };
  for (const v of [...VIEWS.slice(1), VIEWS[0]!, HOME, VIEWS[2]!, VIEWS[0]!]) {
    await clickTo(page, v);
    await expectView(page, v.id);
  }
  await page.keyboard.press('Alt+Shift+4');
  await expectView(page, 'library');
  await page.goBack();
  await expectView(page, 'radiology');
  const state = await page.locator('iframe[title="OHIF viewer"]').evaluate((el: HTMLIFrameElement) => ({
    marker: (el.contentWindow as Window & { __tamiasProbe?: string }).__tamiasProbe ?? null,
    loads: (window as Window & { __ohifLoads?: number }).__ohifLoads ?? -1,
  }));
  expect(state).toEqual({ marker: 'kept', loads: 0 });
  expect(errors).toEqual([]);
});

test('workspace shortcuts work while the OHIF viewer has focus', async ({ page }) => {
  await page.goto('/#/radiology');
  await waitForOhif(page);
  await page.locator('iframe[title="OHIF viewer"]').evaluate((el: HTMLIFrameElement) => {
    el.focus();
    el.contentWindow?.focus();
  });
  await expect(page.locator('iframe[title="OHIF viewer"]')).toBeFocused();
  // The shell attaches its listener when focus moves into the frame.
  await page.waitForTimeout(100);
  await page.frameLocator('iframe[title="OHIF viewer"]').locator('body').press('Alt+Shift+3');
  await expectView(page, 'evaluate');
});

test('icon-only buttons have accessible names', async ({ page }) => {
  for (const view of ['home', 'radiology'] as const) {
    await page.goto(`/#/${view}`);
    await expectView(page, view);
    const unnamed = await page.evaluate(() =>
      Array.from(document.querySelectorAll('button'))
        .filter((b) => b.offsetParent !== null)
        .filter((b) => !(b.getAttribute('aria-label') || b.textContent?.trim() || b.getAttribute('aria-labelledby')))
        .map((b) => b.outerHTML.slice(0, 120))
    );
    expect(unnamed, view).toEqual([]);
  }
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
