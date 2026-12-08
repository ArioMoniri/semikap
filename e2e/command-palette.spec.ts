import { expect, test, type Page } from '@playwright/test';

/**
 * The command palette (docs/design/UX_SIMPLIFICATION.md §6): Ctrl+K and ⌘K
 * open it anywhere, the OHIF viewer frame included; typing finds pages,
 * tasks, settings rows and glossary terms by plain names, old names and
 * synonyms; Enter goes there; Esc closes it and gives focus back.
 */

const palette = (page: Page) => page.getByRole('dialog', { name: 'Command palette' });
const field = (page: Page) =>
  palette(page).getByRole('combobox', { name: 'Search or run a command' });

/**
 * Press the shortcut until the palette is open: right after a navigation the
 * shell may not have bound its key listener yet, and that press is lost.
 */
async function openPalette(page: Page, key = 'Control+K'): Promise<void> {
  await expect(async () => {
    if (!(await palette(page).isVisible())) await page.keyboard.press(key);
    await expect(field(page)).toBeFocused({ timeout: 1000 });
  }).toPass();
}

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  return errors;
}

test('Ctrl+K and ⌘K open it as an accessible combobox', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/#/benchmark/score');
  await expect(page.getByRole('main', { name: 'Benchmark' })).toBeVisible();

  for (const key of ['Control+K', 'Meta+K']) {
    await openPalette(page, key);
    await expect(palette(page)).toBeVisible();
    await expect(palette(page)).toHaveAttribute('aria-modal', 'true');
    await expect(field(page)).toBeFocused();
    const list = palette(page).getByRole('listbox', { name: 'Results' });
    await expect(field(page)).toHaveAttribute('aria-controls', (await list.getAttribute('id'))!);
    // Before typing: the Home tasks.
    await expect(list.getByRole('option').first()).toHaveText(/Open a study/);
    await page.keyboard.press('Escape');
    await expect(palette(page)).toBeHidden();
  }

  // The same key closes it again.
  await page.keyboard.press('Control+K');
  await expect(palette(page)).toBeVisible();
  await page.keyboard.press('Control+K');
  await expect(palette(page)).toBeHidden();
  expect(errors).toEqual([]);
});

test('"drift" then Enter lands on Monitoring', async ({ page }) => {
  await page.goto('/#/models');
  await expect(page.getByRole('main', { name: 'Models' })).toBeVisible();
  await openPalette(page);
  await field(page).fill('drift');
  const first = palette(page).getByRole('option').first();
  await expect(first).toHaveAttribute('aria-selected', 'true');
  await expect(field(page)).toHaveAttribute(
    'aria-activedescendant',
    (await first.getAttribute('id'))!
  );
  await page.keyboard.press('Enter');
  await expect(palette(page)).toBeHidden();
  await expect(page.getByRole('heading', { level: 1, name: 'Monitoring' })).toBeVisible();
  await expect(page).toHaveURL(/#\/benchmark\/monitoring$/);
  await expect(page.locator('main[data-view="benchmark"]')).toBeFocused();
});

test('arrow keys move the selection and Tab filters without leaving the field', async ({
  page,
}) => {
  await page.goto('/#/benchmark');
  // The shortcut is bound once the shell has rendered.
  await expect(page.getByRole('main', { name: 'Benchmark' })).toBeVisible();
  await openPalette(page);
  await field(page).fill('compare');
  const options = palette(page).getByRole('option');
  await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(field(page)).toHaveAttribute(
    'aria-activedescendant',
    (await options.nth(1).getAttribute('id'))!
  );
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(options.last()).toHaveAttribute('aria-selected', 'true');

  // Tab narrows to one group at a time; focus stays trapped in the field.
  await page.keyboard.press('Tab');
  await expect(field(page)).toBeFocused();
  await expect(palette(page).getByRole('group')).toHaveCount(1);
  await expect(palette(page).getByRole('group').first()).toHaveAccessibleName('Tasks');
  await page.keyboard.press('Shift+Tab');
  await expect(field(page)).toBeFocused();
  expect(await palette(page).getByRole('group').count()).toBeGreaterThan(1);
});

test('a settings row is focused and highlighted after choosing it', async ({ page }) => {
  await page.goto('/#/radiology');
  await expect(page.getByRole('main', { name: 'Radiology' })).toBeVisible();
  await openPalette(page);
  await field(page).fill('hugging face token');
  await expect(palette(page).getByRole('option').first()).toContainText('Hugging Face token');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main', { name: 'Settings' })).toBeVisible();
  const row = page.locator('#setting-huggingface-token');
  await expect(row).toBeFocused();
  await expect(row).toHaveAttribute('data-highlight', 'true');
  await expect(row).toBeInViewport();

  // Already in Settings: another row, without leaving the page.
  await openPalette(page);
  await field(page).fill('theme');
  await page.keyboard.press('Enter');
  await expect(page.locator('#setting-theme')).toBeFocused();
  await expect(page.getByRole('main', { name: 'Settings' })).toBeVisible();
});

test('a glossary term shows its definition', async ({ page }) => {
  await page.goto('/#/benchmark');
  // The shortcut is bound once the shell has rendered.
  await expect(page.getByRole('main', { name: 'Benchmark' })).toBeVisible();
  await openPalette(page);
  await field(page).fill('what is hd95');
  await page.keyboard.press('Enter');
  await expect(palette(page)).toBeVisible();
  const heading = palette(page).getByRole('heading', { name: 'Boundary error (HD95, mm)' });
  await expect(heading).toBeFocused();
  await expect(palette(page)).toContainText('95% of each mask');
  await expect(palette(page)).toContainText('Lower is better');

  // Focus stays in the dialog: Tab cycles through its controls only.
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('Tab');
    expect(await palette(page).evaluate((d) => d.contains(document.activeElement))).toBe(true);
  }
  await palette(page).getByRole('button', { name: 'Back to results' }).click();
  await expect(field(page)).toBeFocused();
  await expect(palette(page).getByRole('option').first()).toBeVisible();

  // The renames of §9.2 find the new names: "lock" finds Freeze.
  await field(page).fill('lock');
  await expect(
    palette(page)
      .getByRole('option', { name: /Freeze/ })
      .first()
  ).toBeVisible();
});

test('Esc closes it and gives focus back to where it was', async ({ page }) => {
  await page.goto('/#/benchmark');
  // The shortcut is bound once the shell has rendered.
  await expect(page.getByRole('main', { name: 'Benchmark' })).toBeVisible();
  const rail = page.getByRole('navigation', { name: 'Workspaces' });
  const models = rail.getByRole('button', { name: 'Models', exact: true });
  await models.focus();
  await openPalette(page);
  await expect(field(page)).toBeFocused();
  await field(page).fill('dice');
  await page.keyboard.press('Escape');
  await expect(palette(page)).toBeHidden();
  await expect(models).toBeFocused();

  // The top-bar button opens it too, and gets focus back.
  const search = page.getByRole('button', { name: 'Search or run a command' });
  await search.click();
  await expect(field(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(search).toBeFocused();

  // A click outside closes it.
  await search.click();
  await page.mouse.click(100, 450);
  await expect(palette(page)).toBeHidden();
});

test('works while the OHIF viewer has focus, and gives focus back to it', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/');
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('No study open', {
    timeout: 90_000,
  });
  const frame = page.locator('iframe[title="OHIF viewer"]');
  await frame.evaluate((el: HTMLIFrameElement) => {
    el.focus();
    el.contentWindow?.focus();
  });
  await expect(frame).toBeFocused();
  // The shell attaches its listener when focus moves into the frame.
  await page.waitForTimeout(100);
  await page.frameLocator('iframe[title="OHIF viewer"]').locator('body').press('Control+K');
  await expect(palette(page)).toBeVisible();
  await expect(field(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(palette(page)).toBeHidden();
  await expect(frame).toBeFocused();

  // ⌘K from the frame, then a command.
  await page.frameLocator('iframe[title="OHIF viewer"]').locator('body').press('Meta+K');
  await expect(field(page)).toBeFocused();
  await field(page).fill('drift');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Monitoring' })).toBeVisible();
  expect(errors).toEqual([]);
});
