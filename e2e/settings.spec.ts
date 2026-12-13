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

test('every setting row is on its page, and its id opens that page', async ({ page }) => {
  // Loaded at run time so the e2e type check does not take in the app's sources.
  const registry = '../src/lib/ui/commands.ts';
  const { SETTINGS } = (await import(registry)) as {
    SETTINGS: readonly { id: string; page: string }[];
  };
  expect(SETTINGS.length).toBeGreaterThan(10);
  await openSettings(page, '#/settings/general');
  for (const s of SETTINGS) {
    await page.evaluate((id) => void (window.location.hash = `#/settings/${id}`), s.id);
    if (s.id === 'label-schema') {
      // Label lists moved to Library (#94): the old address opens them there (e2e/label-schema.spec.ts checks the row).
      await expect(page, s.id).toHaveURL(/#\/library\/labels$/);
      await openSettings(page, '#/settings/general');
      continue;
    }
    await expect(page, s.id).toHaveURL(new RegExp(`#/settings/${s.page}$`));
    await expect(page.locator(`#settings-${s.page} #setting-${s.id}`), s.id).toBeVisible();
  }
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

const HF_KEY = 'tamias.hfToken.v1__u_local-default';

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
  // Kept in the active profile's namespace, not in the shared prefs.
  expect(await page.evaluate((k) => localStorage.getItem(k), HF_KEY)).toBe(TOKEN);
  expect(
    await page.evaluate(() => localStorage.getItem('tamias.userPrefs.v2') ?? '')
  ).not.toContain(TOKEN);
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
  expect(await page.evaluate((k) => localStorage.getItem(k), HF_KEY)).toBeNull();
});

test('a token saved by an older version is dropped, its folder choice kept', async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.setItem(
      'tamias.userPrefs.v1',
      JSON.stringify({
        huggingfaceToken: 'hf_legacyValue123456',
        modelDownloadDirName: 'weights',
        modelStorageChosen: true,
      })
    );
  });
  await openSettings(page, '#/settings/storage');
  await expect(
    page.locator('#setting-huggingface-token').getByTestId('hf-token-state')
  ).toContainText('Not set');
  const stored = await page.evaluate(() => ({
    v1: localStorage.getItem('tamias.userPrefs.v1'),
    v2: JSON.parse(localStorage.getItem('tamias.userPrefs.v2') ?? '{}') as Record<string, unknown>,
    all: Object.keys(localStorage)
      .map((k) => localStorage.getItem(k))
      .join('\n'),
  }));
  expect(stored.v1).toBeNull();
  expect(stored.v2).toEqual({ modelDownloadDirName: 'weights', modelStorageChosen: true });
  expect(stored.all).not.toContain('hf_legacyValue123456');
});

/** What the helper of "Save everything for a demo" (#142) adds to This computer: two lines of text and a gap. */
const COMPUTER_DEMO_LINES = 44;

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
    // This computer › Offline use has a second action, "Save everything for a demo" (#142), beside
    // "Make available offline", with its own line: the page scrolls by at most that line or two.
    const room = group === 'computer' ? COMPUTER_DEMO_LINES : 0;
    expect(scrollHeight, `${group}: ${scrollHeight} > ${clientHeight}`).toBeLessThanOrEqual(clientHeight + room);
  }
});

/** A used browser: 60 log entries, 3 cached weights, 12 recent files and 6 crash reports. */
async function seedData(page: Page) {
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const kinds = ['inference', 'export', 'model-cache', 'app-start', 'app-error', 'model-cache-delete'];
    let text = '';
    for (let i = 0; i < 60; i++) {
      const ts = new Date(Date.now() - (60 - i) * 3600e3).toISOString();
      const kind = kinds[i % kinds.length];
      const message = `${kind} entry ${i}: Exported mask CT_chest_series_${i}.nii.gz (512×512×120, 812.4 KB)`;
      text += JSON.stringify({ ts, kind, message }) + '\n';
    }
    const log = await (await root.getFileHandle('tamias-audit.log', { create: true })).createWritable();
    await log.write(text);
    await log.close();
    const sam = await root.getDirectoryHandle('sam', { create: true });
    for (const n of ['a', 'b', 'c']) {
      const w = await (await sam.getFileHandle(`${n.repeat(64)}.bin`, { create: true })).createWritable();
      await w.write(new Uint8Array(1024));
      await w.close();
    }
    const files = Array.from({ length: 12 }, (_, i) => ({
      id: `f${i}`,
      kind: i % 2 ? 'model' : 'image',
      name: `study_${i}.nii.gz`,
      path: `/data/study_${i}.nii.gz`,
      bytes: 1e6 * (i + 1),
      loadedAt: new Date(Date.now() - i * 1e6).toISOString(),
    }));
    localStorage.setItem('tamias.recentFiles.v1__u_local-default', JSON.stringify(files));
  });
  for (let i = 0; i < 6; i++) {
    await page.evaluate((n) => void setTimeout(() => { throw new Error(`seeded crash ${n}`); }), i);
  }
  await page.waitForTimeout(300);
}

async function overflow(page: Page, group: string): Promise<number> {
  await page.goto(`/#/settings/${group}`);
  await page.reload();
  await expect(page.getByRole('main', { name: 'Settings' })).toBeVisible();
  await expect(page.getByText('Checking…')).toHaveCount(0);
  await page.waitForTimeout(500);
  return page.locator('[data-settings-scroller]').evaluate((el) => el.scrollHeight - el.clientHeight);
}

test('with data, each group still fits at 1440×900 and Files is one line', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page, '#/settings/general');
  await seedData(page);
  for (const group of ['general', 'computer', 'privacy', 'about']) {
    const over = await overflow(page, group);
    expect(over, `${group} overflows by ${over}px`).toBeLessThanOrEqual(group === 'computer' ? COMPUTER_DEMO_LINES : 0);
    if (group === 'computer') {
      const files = page.locator('#setting-files');
      await expect(files.getByTestId('files-summary')).toHaveText('3 cached weights · 12 recent files');
      const show = files.getByRole('button', { name: 'Show' });
      await expect(show).toHaveAttribute('aria-expanded', 'false');
      await show.click();
      await expect(files.getByRole('button', { name: 'Hide' })).toHaveAttribute('aria-expanded', 'true');
      await expect(files.getByText('Cached weights', { exact: true })).toBeVisible();
      await expect(files.getByText('Recent files', { exact: true })).toBeVisible();
    }
  }
});

test('with data at 1024×768, only This computer scrolls, and not by much', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await openSettings(page, '#/settings/general');
  await seedData(page);
  for (const group of ['general', 'computer', 'privacy', 'about']) {
    const over = await overflow(page, group);
    // This computer has seven rows in three sections; at this size the last one (Viewer tools ›
    // OHIF AI tools) starts just below the fold, and its nav link scrolls to it.
    expect(over, `${group} overflows by ${over}px`).toBeLessThanOrEqual(group === 'computer' ? 120 + COMPUTER_DEMO_LINES : 0);
  }
});
