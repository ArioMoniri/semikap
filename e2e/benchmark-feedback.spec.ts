import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { addModelInReview, addModelSheet, dropFiles, example, ohifFrame, waitForViewer } from './fixtures/ohif';

/**
 * Fixes from the second round of user testing: a classification file without a
 * `score` column is never scored as a perfect classifier, AUROC in the paired
 * comparison points to DeLong instead of printing a ranking, the two-score
 * example runs through ROC compare in one step, monitoring CSV errors name
 * every missing column, blocked actions list what is missing, and the per-label score
 * table names the segment.
 */

const EXAMPLE = resolve('examples', 'results', 'classification-results.csv');

async function openBenchmark(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Evaluate' }).click();
  await expect(page.getByRole('heading', { name: 'Comparisons', level: 1 })).toBeVisible();
  return errors;
}

async function openPage(page: Page, name: string): Promise<void> {
  await page.getByRole('navigation', { name: 'Evaluate' }).getByRole('button', { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
}

test('a file without a score column asks for the column and is never scored from the label', async ({ page }) => {
  const errors = await openBenchmark(page);
  await openPage(page, 'Classification and detection');
  const classify = page.getByRole('region', { name: 'Classification', exact: true });
  await classify.locator('input[type=file]').setInputFiles(EXAMPLE);
  await classify.getByRole('button', { name: 'Import labels' }).click();

  // No metrics yet (the old fallback showed AUROC 1.000 and Brier 0): the column is asked for.
  const choose = classify.getByRole('group', { name: 'Choose the score column' });
  await expect(choose).toBeVisible();
  await expect(classify.getByText(/^AUROC/)).toHaveCount(0);
  await expect(choose.getByLabel('Score column')).toHaveValue('scoreA');
  await expect(choose.getByLabel('Score column').locator('option')).toHaveText(['scoreA', 'scoreB']);

  for (const column of ['scoreA', 'scoreB']) {
    await choose.getByLabel('Score column').selectOption(column);
    await classify.getByRole('button', { name: `Import with ${column}` }).click();
    await expect(classify.getByText(/^AUROC/)).toBeVisible();
    await expect(classify.getByText(/^AUROC/)).not.toContainText('1.000');
    await expect(classify.getByText(/^Brier score/)).not.toContainText('0.000');
    await classify.getByLabel('Model name for saved run').fill(column);
    await classify.getByRole('button', { name: 'Save as benchmark run' }).click();
    await expect(classify.getByText(`as ${column}@run`)).toBeVisible();
  }

  // Paired comparison on AUROC: no test can run on one value per run, so no ranking line.
  await openPage(page, 'Leaderboard');
  const paired = page.locator('section[aria-label="Paired model comparison"]');
  await paired.getByRole('button', { name: /^Options/ }).click();
  await paired.getByLabel('Metric').selectOption({ label: 'AUROC (higher is better)' });
  await expect(paired.getByText(/AUROC is one value per run, not per case/)).toBeVisible();
  await expect(paired).not.toContainText('Tied ranks');
  await expect(paired).not.toContainText('Ordering uses');
  await expect(paired.getByRole('table', { name: 'Model ranking' })).toHaveCount(0);
  await paired.getByRole('button', { name: 'Compare AUROCs with DeLong' }).click();
  await expect(page.locator('#benchmark-statistical-comparison')).toBeFocused();

  // Completeness counts the labels of a classification run as references.
  await openPage(page, 'Analysis and governance');
  await expect(page.getByText(/80 have an AI result, 80 have a reference and none have DICOM metadata/)).toBeVisible();
  expect(errors).toEqual([]);
});

test('ROC compare runs DeLong on one file with two score columns, from the bundled example', async ({ page }) => {
  const errors = await openBenchmark(page);
  await openPage(page, 'Leaderboard');
  // With no stored runs the page shows its empty state; the scores-file tools wait behind one row.
  await expect(page.getByText('Your results will appear here')).toBeVisible();
  await page.getByRole('button', { name: /^Compare two classifiers from a scores file/ }).click();
  const roc = page.getByRole('region', { name: 'AUROC comparison' });
  await expect(roc.getByRole('radio', { name: 'One file, two score columns' })).toBeChecked();
  await expect(roc.getByText('Choose a file with two score columns, or load the example.')).toBeVisible();
  await roc.getByRole('button', { name: 'Load example' }).click();
  await expect(roc.getByLabel('Model A score column')).toHaveValue('scoreA');
  await expect(roc.getByLabel('Model B score column')).toHaveValue('scoreB');
  await roc.getByRole('button', { name: 'Compare' }).click();
  const result = roc.getByLabel('AUROC comparison result');
  await expect(result).toContainText('A = scoreA, B = scoreB. 80 paired cases');
  await expect(result).toContainText('ΔAUC (A − B)');
  await expect(result).toContainText('McNemar');

  // The same file, columns swapped: the difference changes sign.
  await roc.getByLabel('Model A score column').selectOption('scoreB');
  await roc.getByLabel('Model B score column').selectOption('scoreA');
  await roc.getByRole('button', { name: 'Compare' }).click();
  await expect(result).toContainText('A = scoreB, B = scoreA');
  expect(errors).toEqual([]);
});

test('a monitoring CSV with several missing columns names them all, as CSV columns', async ({ page }) => {
  await page.goto('/#/monitor/agreement');
  const panel = page.getByTestId('monitoring-panel');
  await expect(panel).toBeVisible();
  const csv = ['exam_id,exam_datetime,ai_model_id,ai_result,read_result', 'e000000000000010,2024-02-01,m,positive,negative'].join(
    '\n',
  );
  await panel.getByLabel('Import monitoring records (CSV or NDJSON)').setInputFiles({
    name: 'export.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv),
  });
  const alert = panel.getByRole('alert');
  await expect(alert).toContainText('export.csv was not loaded: 1 problem.');
  await expect(alert).toContainText('line 1: missing required columns: ai_sw_version, read_source');
  await expect(alert).not.toContainText('aiResult.swVersion');

  // Drift alarms name DICOM fields in words (Monitor › Inputs).
  await panel.getByLabel('Import monitoring records (CSV or NDJSON)').setInputFiles('examples/monitoring/sample.ndjson');
  await expect(panel).toContainText('200 exams');
  await page.getByRole('navigation', { name: 'Monitor' }).getByRole('button', { name: /^Inputs/ }).click();
  const input = panel.getByTestId('input-mix');
  await expect(input.getByRole('region', { name: 'Software version' })).toContainText('revo_ct_23');
  await expect(input).not.toContainText('softwareVersion');
});

test('blocked actions list what is missing instead of disabling every button', async ({ page }) => {
  await openBenchmark(page);
  await openPage(page, 'Score cases');
  // Score cases: one checklist and one disabled primary action on the whole page.
  const current = page.getByRole('region', { name: 'Score the current result' });
  const checklist = current.getByRole('list', { name: /^Before you can score/ });
  await expect(checklist.getByRole('listitem')).toHaveCount(2);
  await expect(checklist.getByRole('listitem').first()).toContainText('Run a model in Radiology');
  await expect(checklist.getByRole('listitem').first()).toContainText('To do');
  await expect(checklist.getByRole('link', { name: 'Open a study' })).toHaveAttribute('href', '#/review/radiology/run');
  await expect(current.getByRole('button', { name: 'Score against reference' })).toBeDisabled();
  const batch = page.getByRole('region', { name: 'Batch', exact: true });
  await expect(batch.getByRole('list', { name: /^Before you can run a batch/ })).toContainText('Add two models under Library (0 of 2)');
  await expect(page.locator('main[data-view="evaluate"] :is(button, input, select):disabled:visible')).toHaveCount(1);

  // Governance: a checklist with a link per output, no disabled buttons.
  await openPage(page, 'Analysis and governance');
  const governance = page.getByRole('region', { name: 'Governance', exact: true });
  await expect(governance.getByRole('list', { name: /^Each output needs one step first/ }).getByRole('listitem')).toHaveCount(3);
  // Only the output that needs nothing (the CLAIM 2024 draft) is offered before any step.
  await expect(governance.getByRole('button', { name: 'Draft checklist' })).toBeVisible();
  await expect(governance.getByRole('button', { disabled: true })).toHaveCount(0);

  // Foundation benchmark: nothing loaded shows an empty state, then the checklist.
  await page.goto('/#/evaluate/new/cases?kind=foundation');
  const bench = page.getByTestId('foundation-benchmark-panel');
  await expect(bench.getByText('No embedding model loaded')).toBeVisible();
  await expect(page.getByTestId('foundation-bench-run')).toHaveCount(0);
  await expect(bench.getByRole('button', { name: 'Download a template' })).toBeVisible();
  // Add the toy encoder in Review › Run (no reload, so it stays loaded), then come back.
  await page.evaluate(() => void (window.location.hash = '#/review/radiology/run'));
  await page.getByTestId('radiology-run-picker').getByTestId('run-add-model').click();
  const sheet = addModelSheet(page);
  await sheet.getByTestId('model-files').setInputFiles(['examples/foundation/toy_encoder.json', 'examples/foundation/toy_encoder.onnx']);
  await expect(sheet.getByTestId('add-model-save')).toHaveText('Add to Library', { timeout: 30_000 });
  await sheet.getByTestId('add-model-save').click();
  await expect(sheet).toBeHidden({ timeout: 30_000 });
  await page.evaluate(() => void (window.location.hash = '#/evaluate/new/cases?kind=foundation'));
  await expect(bench.getByRole('list', { name: /^Before you can run the benchmark/ })).toContainText('Tick at least one model');
  await expect(page.getByTestId('foundation-bench-run')).toBeDisabled();

  // Hugging Face token.
  await page.goto('/#/settings/storage');
  const tokenRow = page.locator('#setting-huggingface-token');
  await tokenRow.getByRole('button', { name: 'Add token' }).click();
  await expect(tokenRow.getByText('Paste a token to save it.')).toBeVisible();
  await expect(tokenRow.getByRole('button', { name: 'Test' })).toHaveAttribute('title', 'Paste a token to test it.');

  // Pathology: no disabled file buttons; models are added through the sheet.
  await page.goto('/#/review/pathology/run');
  await expect(page.getByTestId('pathology-run-picker').getByTestId('run-add-model')).toBeEnabled();
});

test('the per-label score table names the segment, not its number', async ({ page }) => {
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await dropFiles(page.getByTestId('image-dropzone'), [example('CT_AVM.nii.gz')]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('CT_AVM.nii.gz', { timeout: 120_000 });
  await page.getByRole('tab', { name: 'Run' }).click();
  await addModelInReview(page, [example('threshold_seg.onnx'), example('threshold_seg.json')]);
  const run = page.getByRole('button', { name: 'Run model on this series' });
  await expect(run).toBeEnabled({ timeout: 30_000 });
  await run.click();
  const frame = await ohifFrame(page);
  await expect(frame.getByText('bright_voxels').first()).toBeVisible({ timeout: 120_000 });

  await page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Evaluate' }).click();
  await openPage(page, 'Score cases');
  await page.getByRole('button', { name: 'Use current result' }).click();
  await page.getByLabel('Compute surface distances (HD95, ASSD). Slower on large volumes.').uncheck();
  await page.getByRole('button', { name: 'Score against reference' }).click();
  const table = page.getByRole('table', { name: 'Scores per label' });
  await expect(table).toContainText('bright_voxels', { timeout: 60_000 });
  await expect(table.getByRole('row').nth(1)).toContainText('1.000');
});
