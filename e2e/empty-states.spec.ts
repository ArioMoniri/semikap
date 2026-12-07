import { expect, test } from '@playwright/test';

/**
 * Empty states (docs/design/UX_SIMPLIFICATION.md §8.1): each offers the bundled
 * example and a template, and examples load through the normal import path.
 * Options rows (§5) are keyboard operable and remember being open.
 */

test('the empty Leaderboard loads the example results and lights up', async ({ page }) => {
  await page.goto('/#/benchmark/leaderboard');
  await expect(page.getByText('Your comparisons will appear here')).toBeVisible();
  await page.getByRole('button', { name: 'Try with example data' }).click();
  await expect(page.getByRole('table', { name: 'Model ranking' })).toContainText('nnUNet-3d');
  await expect(page.getByText('Your comparisons will appear here')).toHaveCount(0);
});

test('Options rows are keyboard operable and remembered per profile', async ({ page }) => {
  await page.goto('/#/benchmark/leaderboard');
  await page.getByRole('button', { name: 'Try with example data' }).click();
  const paired = page.locator('section[aria-label="Paired model comparison"]');
  const options = paired.getByRole('button', { name: /^Options/ });
  await expect(options).toHaveAttribute('aria-expanded', 'false');
  await expect(paired.getByLabel('Significance level α')).toHaveCount(0);
  await options.focus();
  await page.keyboard.press('Enter');
  await expect(options).toHaveAttribute('aria-expanded', 'true');
  await expect(paired.getByLabel('Significance level α')).toBeVisible();
  await page.reload();
  await expect(page.locator('section[aria-label="Paired model comparison"]').getByRole('button', { name: /^Options/ })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
});

test('Monitoring and Agent traces offer their bundled examples', async ({ page }) => {
  await page.goto('/#/benchmark/monitoring');
  const monitoring = page.getByTestId('monitoring-panel');
  await expect(monitoring).not.toContainText('examples/');
  await expect(monitoring).not.toContainText(/tamias\.monitor\.v\d/);
  await monitoring.getByRole('button', { name: 'Use the sample records' }).click();
  await expect(monitoring).toContainText('200 exams');

  await page.goto('/#/benchmark/traces');
  const traces = page.getByRole('region', { name: 'Diagnostic trace evaluation' });
  await expect(traces).not.toContainText('examples/');
  await traces.getByRole('button', { name: 'Use the example work-up' }).click();
  await expect(page.getByText('8 traces from 1 file')).toBeVisible();
});

test('Classification loads its example; Detection offers a template', async ({ page }) => {
  await page.goto('/#/benchmark/tasks');
  const classify = page.getByRole('region', { name: 'Classification', exact: true });
  await classify.getByRole('button', { name: 'Try with example data' }).click();
  // The example has a score column per model, so it asks which one to use.
  await expect(classify.getByRole('group', { name: 'Choose the score column' })).toBeVisible();

  const detection = page.getByRole('region', { name: 'Detection', exact: true });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    detection.getByRole('button', { name: 'Download a template' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('tamias-detection-template.json');
});
