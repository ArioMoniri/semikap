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

test('collapsing the scores-file tools keeps the loaded file and its result', async ({ page }) => {
  await page.goto('/#/benchmark/leaderboard');
  const row = page.getByRole('button', { name: /^Compare two classifiers from a scores file/ });
  await row.click();
  const roc = page.getByRole('region', { name: 'AUROC comparison' });
  await roc.getByRole('button', { name: 'Load example' }).click();
  await roc.getByRole('button', { name: 'Compare' }).click();
  const result = roc.getByLabel('AUROC comparison result');
  await expect(result).toContainText('80 paired cases');

  await row.click();
  await expect(row).toHaveAttribute('aria-expanded', 'false');
  await expect(result).toBeHidden();
  await row.click();
  await expect(result).toBeVisible();
  await expect(result).toContainText('80 paired cases');
});

test('the scores-file tools have their own α, with Reset that keeps focus in the row', async ({ page }) => {
  await page.goto('/#/benchmark/leaderboard');
  await page.getByRole('button', { name: /^Compare two classifiers from a scores file/ }).click();
  const toggle = page.getByRole('button', { name: /^Significance/ });
  await expect(toggle).toContainText('α 0.05 (95% CI)');
  await toggle.click();
  const alpha = page.getByLabel('Significance level α');
  await alpha.fill('0.1');
  await expect(toggle).toContainText('α 0.1 (90% CI)');
  // The state word is part of the toggle's description, not colour alone.
  await expect(toggle).toHaveAccessibleDescription(/Changed/);
  await page.getByRole('button', { name: 'Reset significance to defaults' }).click();
  await expect(alpha).toHaveValue('0.05');
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAccessibleDescription(/Defaults/);
});

test('choosing a file keeps focus on the picker that was used', async ({ page }) => {
  await page.goto('/#/benchmark/tasks');
  const classify = page.getByRole('region', { name: 'Classification', exact: true });
  const choose = classify.getByRole('button', { name: 'Choose file…' });
  await choose.focus();
  await classify.locator('input[type=file]').setInputFiles({
    name: 'labels.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('caseId,label,score\nc1,1,0.9\nc2,0,0.2\n'),
  });
  await expect(classify.getByText('labels.csv')).toBeVisible();
  await expect(choose).toBeFocused();

  const detection = page.getByRole('region', { name: 'Detection', exact: true });
  const predictions = detection.getByRole('button', { name: 'Choose file…' }).first();
  await predictions.focus();
  await detection.getByLabel('Predictions').setInputFiles({
    name: 'preds.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify([{ caseId: 'c1', x: 1, y: 1, w: 4, h: 4, score: 0.9 }])),
  });
  await expect(detection.getByText('Choose the references file too.')).toBeVisible();
  await expect(predictions).toBeFocused();
});

test.describe('when an example cannot be fetched', () => {
  test.use({ serviceWorkers: 'block' });

  test('the empty state says so instead of failing silently', async ({ page }) => {
    await page.route(/\/assets\/pe-workup[^/]*\.js$/, (route) => route.abort());
    await page.goto('/#/benchmark/traces');
    const traces = page.getByRole('region', { name: 'Diagnostic trace evaluation' });
    await traces.getByRole('button', { name: 'Use the example work-up' }).click();
    await expect(traces.getByRole('alert')).toContainText('Could not load the example:');
    await expect(traces.getByRole('button', { name: 'Use the example work-up' })).toBeEnabled();
  });
});
