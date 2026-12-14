import { expect, test, type Page } from '@playwright/test';

/**
 * The command palette (docs/design/UX_SIMPLIFICATION.md §6): Ctrl+K (⌘K on a
 * Mac) opens it anywhere, the OHIF viewer frame included; typing finds pages,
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

test('Ctrl+K opens it as an accessible combobox', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/#/evaluate/score');
  await expect(page.getByRole('main', { name: 'Evaluate' })).toBeVisible();

  await openPalette(page);
  await expect(palette(page)).toBeVisible();
  await expect(palette(page)).toHaveAttribute('aria-modal', 'true');
  await expect(field(page)).toBeFocused();
  const list = palette(page).getByRole('listbox', { name: 'Results' });
  await expect(field(page)).toHaveAttribute('aria-controls', (await list.getAttribute('id'))!);
  await expect(field(page)).toHaveAccessibleDescription(/Enter opens/);
  // Before typing: the Home tasks, in Home's order.
  await expect(list.getByRole('option').first()).toHaveText(/Compare two models/);
  // The shell behind is inert; a polite live region counts the results.
  await expect(
    page.locator('main[data-view="evaluate"]').locator('xpath=ancestor::*[@inert]')
  ).toHaveCount(1);
  await field(page).fill('theme');
  await expect(page.locator('[data-palette-live]')).toHaveText('1 result.');
  await page.keyboard.press('Tab');
  await expect(page.locator('[data-palette-live]')).toHaveText('No results in Tasks.');
  await page.keyboard.press('Escape');
  await expect(palette(page)).toBeHidden();
  await expect(page.locator('[inert]')).toHaveCount(0);

  // ⌘K is not the shortcut off a Mac; the top bar says Ctrl K.
  await page.keyboard.press('Meta+K');
  await page.waitForTimeout(200);
  await expect(palette(page)).toBeHidden();
  await expect(page.getByRole('button', { name: 'Search or run a command' })).toContainText(
    'Ctrl K'
  );

  // The same key closes it again.
  await page.keyboard.press('Control+K');
  await expect(palette(page)).toBeVisible();
  await page.keyboard.press('Control+K');
  await expect(palette(page)).toBeHidden();
  expect(errors).toEqual([]);
});

test.describe('on a Mac', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' });
      Object.defineProperty(Navigator.prototype, 'userAgentData', {
        get: () => ({ platform: 'macOS' }),
      });
    });
  });

  test('⌘K opens it, Ctrl+K does not, and labels say Option', async ({ page }) => {
    await page.goto('/#/evaluate');
    await expect(page.getByRole('main', { name: 'Evaluate' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Search or run a command' })).toContainText('⌘K');
    await openPalette(page, 'Meta+K');
    await field(page).fill('pathology');
    await expect(palette(page).getByRole('option').first()).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await expect(palette(page)).toContainText('Option+Shift+2');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+K');
    await page.waitForTimeout(200);
    await expect(palette(page)).toBeHidden();
  });
});

test('Enter runs the best match: "files" opens Settings › Files', async ({ page }) => {
  await page.goto('/#/radiology');
  await expect(page.getByRole('main', { name: 'Radiology' })).toBeVisible();
  await openPalette(page);
  await field(page).fill('files');
  await expect(palette(page).getByRole('option', { selected: true })).toContainText('Files');
  await page.keyboard.press('Enter');
  await expect(page.locator('#setting-files')).toBeFocused();
});

test('"Show keyboard shortcuts" opens the shortcuts dialog', async ({ page }) => {
  await page.goto('/#/radiology');
  await expect(page.getByRole('main', { name: 'Radiology' })).toBeVisible();
  await openPalette(page);
  await field(page).fill('show keyboard shortcuts');
  await expect(palette(page).getByRole('option', { selected: true })).toContainText(
    'Show keyboard shortcuts'
  );
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(dialog).toBeVisible();
  await expect(palette(page)).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('the profile task opens the profile picker', async ({ page }) => {
  await page.goto('/#/evaluate');
  await expect(page.getByRole('main', { name: 'Evaluate' })).toBeVisible();
  await openPalette(page);
  await field(page).fill('switch profile');
  await page.keyboard.press('Enter');
  await expect(palette(page)).toBeHidden();
  await expect(page.getByRole('dialog', { name: 'Profiles' })).toBeVisible();
});

test('"drift" then Enter lands on Monitor › Inputs', async ({ page }) => {
  await page.goto('/#/library');
  await expect(page.getByRole('main', { name: 'Library' })).toBeVisible();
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
  await expect(page.getByRole('heading', { level: 1, name: 'Inputs' })).toBeVisible();
  await expect(page).toHaveURL(/#\/monitor\/inputs$/);
  await expect(page.locator('main[data-view="monitor"]')).toBeFocused();
});

test('arrow keys move the selection and Tab filters without leaving the field', async ({
  page,
}) => {
  await page.goto('/#/evaluate');
  // The shortcut is bound once the shell has rendered.
  await expect(page.getByRole('main', { name: 'Evaluate' })).toBeVisible();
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
  await page.goto('/#/evaluate');
  // The shortcut is bound once the shell has rendered.
  await expect(page.getByRole('main', { name: 'Evaluate' })).toBeVisible();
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
  // Esc goes back to the results first; so does the Back button.
  await page.keyboard.press('Escape');
  await expect(palette(page)).toBeVisible();
  await expect(field(page)).toBeFocused();
  await expect(palette(page).getByRole('option').first()).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(heading).toBeFocused();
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
  await page.goto('/#/evaluate');
  // The shortcut is bound once the shell has rendered.
  await expect(page.getByRole('main', { name: 'Evaluate' })).toBeVisible();
  const rail = page.getByRole('navigation', { name: 'Workspaces' });
  const models = rail.getByRole('button', { name: 'Library', exact: true });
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
  await page.goto('/#/radiology');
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

  // Again from the frame, then a command.
  await page.frameLocator('iframe[title="OHIF viewer"]').locator('body').press('Control+K');
  await expect(field(page)).toBeFocused();
  await field(page).fill('drift');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Inputs' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('shortcuts still work in the viewer after it restarts', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/#/radiology');
  const study = page.getByRole('status', { name: 'Study' });
  await expect(study).toContainText('No study open', { timeout: 90_000 });
  const frame = page.locator('iframe[title="OHIF viewer"]');
  const body = page.frameLocator('iframe[title="OHIF viewer"]').locator('body');
  await frame.evaluate((el: HTMLIFrameElement) => {
    el.focus();
    el.contentWindow?.focus();
  });
  await page.waitForTimeout(100);
  await body.press('Control+K');
  await expect(field(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(frame).toBeFocused();

  // What the app does on a profile switch (bridge.clearViewer): the same
  // frame window loads a fresh document, and its old listeners are gone.
  await frame.evaluate((el: HTMLIFrameElement) => {
    const w = el.contentWindow as (Window & { __beforeRestart?: boolean }) | null;
    if (!w) throw new Error('no viewer window');
    w.__beforeRestart = true;
    w.location.replace(`${location.origin}/ohif/`);
  });
  await expect
    .poll(() =>
      frame.evaluate((el: HTMLIFrameElement) => {
        const w = el.contentWindow as (Window & { __beforeRestart?: boolean }) | null;
        return !w?.__beforeRestart && w?.document.readyState === 'complete';
      })
    )
    .toBe(true);
  await frame.evaluate((el: HTMLIFrameElement) => {
    el.focus();
    el.contentWindow?.focus();
  });
  await expect(frame).toBeFocused();

  // Keys go to the frame's new document, which has focus.
  const frameHasFocus = () =>
    frame.evaluate((el: HTMLIFrameElement) => el.contentDocument?.hasFocus() ?? false);
  await expect.poll(frameHasFocus).toBe(true);
  await page.keyboard.press('Control+K');
  await expect(palette(page)).toBeVisible();
  await expect(field(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(frame).toBeFocused();
  await expect.poll(frameHasFocus).toBe(true);
  await page.keyboard.press('Alt+Shift+3');
  await expect(page.getByRole('main', { name: 'Evaluate' })).toBeVisible();
  expect(errors).toEqual([]);
});
