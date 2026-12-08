import { expect, test, type Page } from '@playwright/test';

/**
 * Settings (docs/design/UX_SIMPLIFICATION.md §3.6, §3.7, §13 row 14): grouped
 * nav with a search field, one screen per group, `#/settings` lands on
 * General, the Keyboard shortcuts dialog (also on `?`), and the Hugging Face
 * token row that never shows the token back.
 */

const nav = (page: Page) => page.getByRole('navigation', { name: 'Settings sections' });
const search = (page: Page) => nav(page).getByRole('searchbox', { name: 'Search settings' });
const shortcuts = (page: Page) => page.getByRole('dialog', { name: 'Keyboard shortcuts' });

async function openSettings(page: Page, hash = '#/settings') {
  await page.goto(`/${hash}`);
  await expect(page.getByRole('main', { name: 'Settings' })).toBeVisible();
}

test('old #/settings links land on General', async ({ page }) => {
  await openSettings(page, '#/settings');
  await expect(page).toHaveURL(/#\/settings\/general$/);
  await expect(page.getByRole('heading', { level: 2, name: 'General' })).toBeVisible();
  await expect(nav(page).getByRole('link', { name: 'Appearance' })).toHaveAttribute('aria-current', 'page');
  // An old section name opens the group it is in now.
  await openSettings(page, '#/settings/privacy-and-audit');
  await expect(page).toHaveURL(/#\/settings\/privacy$/);
  await expect(page.locator('#setting-crash-reports')).toBeVisible();
});

test('the nav opens each group and page; Exit returns to the last workspace', async ({ page }) => {
  await page.goto('/#/monitor');
  await expect(page.getByRole('main', { name: 'Monitor' })).toBeVisible();
  await page.keyboard.press('Alt+Shift+0');
  await expect(page.getByRole('main', { name: 'Settings' })).toBeVisible();
  await nav(page).getByRole('link', { name: 'Storage' }).click();
  await expect(page).toHaveURL(/#\/settings\/storage$/);
  await expect(page.getByRole('heading', { level: 2, name: 'This computer' })).toBeVisible();
  await expect(page.locator('#settings-storage')).toBeFocused();
  await nav(page).getByRole('link', { name: 'Activity log' }).click();
  await expect(page).toHaveURL(/#\/settings\/activity$/);
  await expect(page.locator('#setting-audit-log')).toBeVisible();
  await page.getByRole('button', { name: 'Exit settings' }).click();
  await expect(page.getByRole('main', { name: 'Monitor' })).toBeVisible();
  // The rail opens Settings where it was left.
  await page.keyboard.press('Alt+Shift+0');
  await expect(page).toHaveURL(/#\/settings\/activity$/);
});

test('search finds a setting and focuses it', async ({ page }) => {
  await openSettings(page);
  await search(page).fill('token');
  const results = nav(page).getByRole('list', { name: 'Matching settings' });
  await expect(results.getByRole('button').first()).toContainText('Hugging Face token');
  await expect(results.getByRole('button').first()).toContainText('This computer › Storage');
  await page.keyboard.press('Enter');
  const row = page.locator('#setting-huggingface-token');
  await expect(row).toBeFocused();
  await expect(row).toHaveAttribute('data-highlight', 'true');
  await expect(row).toBeInViewport();
  await expect(page).toHaveURL(/#\/settings\/storage$/);

  // A description word, then a click.
  await search(page).fill('cross-origin');
  await nav(page).getByRole('button', { name: /CPU threads/ }).click();
  await expect(page.locator('#setting-cpu-threads')).toBeFocused();

  await search(page).fill('qwzx');
  await expect(nav(page)).toContainText("No settings match ‘qwzx’");
  // Esc clears the search and the nav comes back.
  await search(page).press('Escape');
  await expect(search(page)).toHaveValue('');
  await expect(nav(page).getByRole('link', { name: 'Appearance' })).toBeVisible();
});

test('? opens the keyboard shortcuts, not while typing; Esc gives focus back', async ({ page }) => {
  await openSettings(page, '#/settings/keyboard');
  const show = page.getByRole('button', { name: 'Show shortcuts' });
  await show.click();
  await expect(shortcuts(page)).toBeVisible();
  await expect(shortcuts(page).getByRole('table', { name: 'Keyboard shortcuts' })).toContainText('Search or run a command');
  await page.keyboard.press('Escape');
  await expect(shortcuts(page)).toBeHidden();
  await expect(show).toBeFocused();

  // Typing ? in a field types it.
  await search(page).fill('');
  await search(page).press('?');
  await expect(search(page)).toHaveValue('?');
  await expect(shortcuts(page)).toBeHidden();
  await search(page).fill('');

  // Anywhere else, ? opens the dialog; focus stays inside it and returns on Esc.
  const exit = page.getByRole('button', { name: 'Exit settings' });
  await exit.focus();
  await page.keyboard.press('?');
  await expect(shortcuts(page)).toBeVisible();
  await expect(shortcuts(page).getByRole('button', { name: 'Close' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(shortcuts(page).getByRole('button', { name: 'Close' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(shortcuts(page)).toBeHidden();
  await expect(exit).toBeFocused();

  // In a workspace too.
  await page.goto('/#/evaluate');
  await expect(page.getByRole('main', { name: 'Evaluate' })).toBeVisible();
  await expect(async () => {
    if (!(await shortcuts(page).isVisible())) await page.keyboard.press('?');
    await expect(shortcuts(page)).toBeVisible({ timeout: 1000 });
  }).toPass();
});

test('the Hugging Face token row never shows the token', async ({ page }) => {
  const TOKEN = 'hf_e2eSecretValue123456';
  await openSettings(page, '#/settings/storage');
  const row = page.locator('#setting-huggingface-token');
  await expect(row.getByTestId('hf-token-state')).toContainText('Not set');
  await expect(row.getByRole('textbox')).toHaveCount(0);

  await row.getByRole('button', { name: 'Add token' }).click();
  const input = row.getByLabel('Hugging Face access token');
  await expect(input).toBeFocused();
  await expect(input).toHaveAttribute('type', 'password');
  await expect(row.getByText('Paste a token to save it.')).toBeVisible();
  await input.fill(TOKEN);
  await row.getByRole('button', { name: 'Save' }).click();

  await expect(row.getByTestId('hf-token-state')).toContainText('Set');
  await expect(row.getByRole('status').first()).toHaveText('Token saved.');
  await expect(row.getByRole('button', { name: 'Change' })).toBeFocused();
  await expect(row.getByLabel('Hugging Face access token')).toHaveCount(0);
  // Stored where it always was.
  const stored = await page.evaluate(
    () => (JSON.parse(localStorage.getItem('tamias.userPrefs.v1') ?? '{}') as { huggingfaceToken?: string }).huggingfaceToken
  );
  expect(stored).toBe(TOKEN);
  const html = () => page.evaluate(() => document.documentElement.outerHTML);
  expect(await html()).not.toContain(TOKEN);

  // Change opens an empty field: the saved token is not put back.
  await row.getByRole('button', { name: 'Change' }).click();
  await expect(row.getByLabel('Hugging Face access token')).toHaveValue('');
  expect(await html()).not.toContain(TOKEN);
  await row.getByRole('button', { name: 'Cancel' }).click();
  await expect(row.getByRole('button', { name: 'Change' })).toBeFocused();

  // After a reload too.
  await page.reload();
  await expect(row.getByTestId('hf-token-state')).toContainText('Set');
  expect(await html()).not.toContain(TOKEN);

  await row.getByRole('button', { name: 'Remove' }).click();
  await expect(row.getByTestId('hf-token-state')).toContainText('Not set');
  await expect(row.getByRole('button', { name: 'Add token' })).toBeFocused();
  const after = await page.evaluate(
    () => (JSON.parse(localStorage.getItem('tamias.userPrefs.v1') ?? '{}') as { huggingfaceToken?: string }).huggingfaceToken
  );
  expect(after).toBe('');
});

test('each group fits on one screen at 1440×900', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const group of ['general', 'computer', 'privacy', 'about']) {
    await openSettings(page, `#/settings/${group}`);
    const scroller = page.locator('[data-settings-scroller]');
    // Let async rows (offline status, cached files, the log) settle.
    await expect(page.getByText('Checking…')).toHaveCount(0);
    await page.waitForTimeout(300);
    const { scrollHeight, clientHeight } = await scroller.evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    expect(scrollHeight, `${group}: ${scrollHeight} > ${clientHeight}`).toBeLessThanOrEqual(clientHeight);
  }
});
