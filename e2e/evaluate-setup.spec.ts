import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * Evaluate's comparisons list and New comparison (UX spec §3.3, §8): an empty
 * profile starts from the list's empty state, goes through the four steps
 * with the bundled example results, runs, lands on the saved comparison with
 * its verdict and comes back to a list that shows it. The step is in the
 * address and the choices survive a reload. Each step stays within the
 * control budget (§10).
 */

const CONTROL_ROLES = [
  'button',
  'link',
  'textbox',
  'searchbox',
  'spinbutton',
  'combobox',
  'listbox',
  'checkbox',
  'radio',
  'switch',
  'slider',
  'tab',
] as const;

async function controls(region: Locator): Promise<{ all: number; disabled: number }> {
  let all = 0;
  let disabled = 0;
  for (const role of CONTROL_ROLES) {
    all += await region.getByRole(role).count();
    disabled += await region.getByRole(role, { disabled: true }).count();
  }
  return { all, disabled };
}

const setup = (page: Page) => page.getByRole('region', { name: 'New comparison', exact: true });

async function withinBudget(page: Page, step: string) {
  const counts = await controls(setup(page));
  expect(counts.all, `${step}: controls`).toBeLessThanOrEqual(12);
  expect(counts.disabled, `${step}: disabled controls`).toBeLessThanOrEqual(1);
}

async function next(page: Page, label: RegExp) {
  await setup(page).getByRole('button', { name: label }).click();
}

test('an empty profile compares the two example models in four steps and the list shows the result', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/evaluate');
  const list = page.getByRole('region', { name: 'Comparisons', exact: true });
  await expect(list.getByText('Your comparisons will appear here')).toBeVisible();
  await list.getByRole('button', { name: 'Compare two models' }).click();

  // 1. What are you comparing?
  await expect(page).toHaveURL(/#\/evaluate\/new\/type$/);
  await expect(setup(page).getByText('Step 1 of 4')).toBeVisible();
  await withinBudget(page, 'type');
  // Next before choosing says what is missing.
  await next(page, /^Next: choose the cases/);
  await expect(setup(page).getByRole('alert')).toHaveText('Choose what you are comparing.');
  await setup(page).getByRole('radio', { name: /^Segmentation/ }).check();
  await next(page, /^Next: choose the cases/);

  // 2. Cases: import results; the import tool is the preview, with its example.
  await expect(page).toHaveURL(/#\/evaluate\/new\/cases$/);
  await expect(setup(page).getByRole('heading', { name: /Cases$/ })).toBeFocused();
  await withinBudget(page, 'cases');
  await setup(page).getByRole('radio', { name: /^Import results/ }).check();
  await setup(page).getByRole('button', { name: 'Load example' }).click();
  await expect(setup(page).getByRole('combobox', { name: 'Results to compare' })).toHaveValue('segmentation-results.csv');
  await withinBudget(page, 'cases, with results');
  await next(page, /^Next: choose the models/);

  // 3. Models: both, with the cases they share in the preview.
  await expect(page).toHaveURL(/#\/evaluate\/new\/models$/);
  await setup(page).getByRole('checkbox', { name: /^nnUNet-3d/ }).check();
  await setup(page).getByRole('checkbox', { name: /^UNet-baseline/ }).check();
  await expect(setup(page)).toContainText('24 shared');
  await withinBudget(page, 'models');
  await next(page, /^Next: review and run/);

  // 4. Review and run.
  await expect(page).toHaveURL(/#\/evaluate\/new\/review$/);
  await expect(setup(page).getByRole('textbox', { name: 'Name' })).toHaveValue('nnUNet-3d vs UNet-baseline');
  await withinBudget(page, 'review');
  await setup(page).getByRole('button', { name: /^Run comparison/ }).click();

  // The saved comparison opens, with its verdict sentence.
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/);
  const result = page.getByRole('region', { name: 'nnUNet-3d vs UNet-baseline', exact: true });
  await expect(result.getByRole('heading', { level: 1, name: 'nnUNet-3d vs UNet-baseline' })).toBeVisible();
  await expect(result.getByTestId('verdict-sentence')).toHaveText(/^nnUNet-3d overlaps the reference better than UNet-baseline/);

  // Back to the list: one row, with its verdict.
  await result.getByRole('button', { name: 'Comparisons' }).click();
  await expect(page).toHaveURL(/#\/evaluate$/);
  const row = list.getByRole('row', { name: /nnUNet-3d vs UNet-baseline/ });
  await expect(row).toContainText('Segmentation');
  await expect(row).toContainText('24');
  await expect(row.locator('[data-chip]')).toHaveText('Clear difference');

  // The palette finds it by name.
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  const field = palette.getByRole('combobox', { name: 'Search or run a command' });
  await expect(async () => {
    if (!(await palette.isVisible())) await page.keyboard.press('Control+K');
    await expect(field).toBeFocused({ timeout: 1000 });
  }).toPass();
  await field.fill('nnUNet-3d vs UNet');
  await expect(palette.getByRole('option', { selected: true })).toContainText('nnUNet-3d vs UNet-baseline');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/);
  expect(errors).toEqual([]);
});

test('"Use the two example models" opens the review step filled in, and Run saves it', async ({ page }) => {
  await page.goto('/#/evaluate');
  const list = page.getByRole('region', { name: 'Comparisons', exact: true });
  await list.getByRole('button', { name: 'Use the two example models' }).click();
  await expect(page).toHaveURL(/#\/evaluate\/new\/review$/);
  await expect(setup(page).getByText('Step 4 of 4')).toBeVisible();
  await expect(setup(page)).toContainText('segmentation-results.csv · 24 cases');
  await setup(page).getByRole('button', { name: 'Edit Models' }).click();
  await expect(page).toHaveURL(/#\/evaluate\/new\/models$/);
  await expect(setup(page).getByRole('checkbox', { name: /^nnUNet-3d/ })).toBeChecked();
  await page.keyboard.press('Control+Enter');
  await expect(page).toHaveURL(/#\/evaluate\/new\/review$/);
  await page.keyboard.press('Control+Enter');
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/);
  await expect(page.getByTestId('verdict-sentence').filter({ visible: true })).toContainText('nnUNet-3d');
});

test('delete and clear ask first in a dialog; Esc keeps everything and focus goes back', async ({ page }) => {
  await page.goto('/#/evaluate');
  const list = page.getByRole('region', { name: 'Comparisons', exact: true });
  await list.getByRole('button', { name: 'Use the two example models' }).click();
  await expect(page).toHaveURL(/#\/evaluate\/new\/review$/);
  await setup(page).getByRole('button', { name: /^Run comparison/ }).click();
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/);

  const result = page.getByRole('region', { name: 'nnUNet-3d vs UNet-baseline', exact: true });
  const remove = result.getByRole('button', { name: 'Delete', exact: true });
  await remove.click();
  const confirm = page.getByRole('alertdialog', { name: 'Delete this comparison?' });
  await expect(confirm.getByRole('button', { name: 'Keep it' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(confirm).toBeHidden();
  await expect(remove).toBeFocused();

  // Clearing the Leaderboard says which comparisons use the results, and can delete them too.
  await page.goto('/#/evaluate/leaderboard');
  await page.getByRole('button', { name: 'Clear results' }).filter({ visible: true }).click();
  const clear = page.getByRole('alertdialog', { name: 'Clear all results?' });
  await expect(clear).toContainText('1 saved comparison uses these results');
  await clear.getByRole('checkbox', { name: 'Delete that comparison too' }).check();
  await clear.getByRole('button', { name: 'Clear results' }).click();
  await expect(clear).toBeHidden();
  await page.goto('/#/evaluate');
  await expect(list.getByText('Your comparisons will appear here')).toBeVisible();
});

test('a reload keeps the step and the choices; a later step with earlier choices missing goes back', async ({ page }) => {
  await page.goto('/#/evaluate/new/models');
  // Nothing chosen yet: the address is corrected to the first step.
  await expect(page).toHaveURL(/#\/evaluate\/new\/type$/);
  await setup(page).getByRole('radio', { name: /^Segmentation/ }).check();
  await next(page, /^Next: choose the cases/);
  await setup(page).getByRole('radio', { name: /^Import results/ }).check();
  await expect(page).toHaveURL(/#\/evaluate\/new\/cases$/);

  await page.reload();
  await expect(page).toHaveURL(/#\/evaluate\/new\/cases$/);
  await expect(setup(page).getByText('Step 2 of 4')).toBeVisible();
  await expect(setup(page).getByRole('radio', { name: /^Import results/ })).toBeChecked();
  await expect(setup(page).getByRole('listitem').first()).toContainText('Segmentation');

  // Back in the browser goes to the previous step; Close keeps the draft.
  await page.goBack();
  await expect(page).toHaveURL(/#\/evaluate\/new\/type$/);
  await setup(page).getByRole('button', { name: 'Close new comparison' }).click();
  await expect(page).toHaveURL(/#\/evaluate$/);
  await page.getByRole('region', { name: 'Comparisons', exact: true }).getByRole('button', { name: 'Compare two models' }).click();
  await expect(setup(page).getByRole('radio', { name: /^Segmentation/ })).toBeChecked();

  // A link with the example asks before it replaces the setup in progress.
  await page.goto('/#/evaluate/new/review?example=segmentation');
  const replace = page.getByRole('alertdialog', { name: 'Replace the comparison you were setting up?' });
  await replace.getByRole('button', { name: 'Keep my choices' }).click();
  await expect(replace).toBeHidden();
  await expect(page).not.toHaveURL(/example/);
  await expect(setup(page).getByRole('listitem').first()).toContainText('Segmentation');
});
