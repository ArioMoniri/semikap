import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

/**
 * Benchmarking-plan features (docs/benchmark/PLAN_STATUS.md): the model record and
 * browser-runtime check, the classification threshold table, the detection FROC
 * score and missed lesions.
 */

async function openWorkspace(page: Page, name: 'Evaluate' | 'Library'): Promise<void> {
  await page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name }).click();
}

async function openBenchmarkPage(page: Page, name: string): Promise<void> {
  await page.getByRole('navigation', { name: 'Evaluate' }).getByRole('button', { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
}

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

test('a registered model shows its browser-runtime check and exports its record', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto('/');
  await openWorkspace(page, 'Library');
  // An empty Library offers the one Add model sheet.
  await page.getByRole('main', { name: 'Library' }).getByRole('button', { name: 'Add a model…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Add a model' });
  await sheet.getByTestId('model-files').setInputFiles([
    { name: 'threshold_seg.onnx', mimeType: 'application/octet-stream', buffer: readFileSync('examples/threshold_seg.onnx') },
    { name: 'threshold_seg.json', mimeType: 'application/json', buffer: readFileSync('examples/threshold_seg.json') },
  ]);
  await expect(sheet.getByTestId('model-check')).toContainText('Intensity-Threshold-Test');
  await sheet.getByTestId('add-model-save').click();
  await expect(sheet).toBeHidden();

  await page.getByTestId('library-row').filter({ hasText: 'Intensity-Threshold-Test' }).click();
  const details = page.getByTestId('model-details');
  await expect(details).toContainText('voxels [1×1×z×y×x] float32');
  await details.getByRole('button', { name: /^ONNX check/ }).click();
  const check = details.getByLabel('Browser runtime check');
  await expect(check).toContainText('WASM runs');
  await expect(check).toContainText('WebGPU runs');
  await expect(check).toContainText('Precision inputs float32');

  const download = page.waitForEvent('download');
  await details.getByRole('button', { name: 'Download model record' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('model-record-Intensity-Threshold-Test-1.0.0.json');
  const record = JSON.parse(readFileSync(await file.path(), 'utf8')) as { schema: string; task: string; onnx: { opset: number } };
  expect(record).toMatchObject({ schema: 'tamias.modelrecord.v1', task: 'segmentation', onnx: { opset: 13 } });
  expect(errors).toEqual([]);
});

test('classification shows a threshold table whose Youden row moves the threshold', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto('/');
  await openWorkspace(page, 'Evaluate');
  await openBenchmarkPage(page, 'Classification and detection');
  const classify = page.getByRole('region', { name: 'Classification', exact: true });
  const rows = ['caseId,label,score', 'a,1,0.9', 'b,0,0.2', 'c,1,0.7', 'd,0,0.4', 'e,1,0.45', 'f,0,0.1'];
  await classify.locator('input[type=file]').setInputFiles({
    name: 'cls.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(rows.join('\n')),
  });
  await classify.getByRole('button', { name: 'Import labels' }).click();
  const table = classify.getByRole('table', { name: 'Threshold table' });
  // #263: a threshold picked on the scored cases is labelled optimistic.
  await expect(table).toContainText('0.450 (highest Youden J): chosen on these cases (optimistic)');
  // At the default 0.50: each rate with its 95% CI and x of n, and the prevalence.
  const at = classify.getByRole('table', { name: 'At this threshold' });
  await expect(at.getByRole('row', { name: /^Sensitivity/ })).toContainText('0.667 (95% CI 0.208–0.939), 2 of 3');
  await expect(at.getByRole('row', { name: /^NPV/ })).toContainText('3 of 4');
  await expect(classify.getByTestId('classify-prevalence')).toContainText('Prevalence in these cases 0.500 (95% CI 0.188–0.812), 3 of 6.');
  await expect(classify.getByTestId('threshold-chosen-here')).toHaveCount(0);
  await table.getByRole('button', { name: 'Use threshold 0.45' }).click();
  await expect(classify.getByText('Threshold 0.45', { exact: true })).toBeVisible();
  await expect(classify.getByTestId('threshold-chosen-here')).toHaveText(
    'Threshold chosen on these cases (optimistic). Fix it before scoring, or score it on other cases.',
  );
  await expect(at.getByRole('row', { name: /^Sensitivity/ })).toContainText('3 of 3');
  expect(errors).toEqual([]);
});

test('detection reports the FROC score and lists missed lesions', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto('/');
  await openWorkspace(page, 'Evaluate');
  await openBenchmarkPage(page, 'Classification and detection');
  const detect = page.getByRole('region', { name: 'Detection', exact: true });
  const refs = [
    { caseId: 'a', x: 10, y: 10, w: 20, h: 20 },
    { caseId: 'a', x: 60, y: 60, w: 10, h: 10 },
  ];
  const preds = [
    { caseId: 'a', x: 11, y: 11, w: 20, h: 20, score: 0.9 },
    { caseId: 'a', x: 100, y: 100, w: 5, h: 5, score: 0.4 },
    { caseId: 'a', x: 61, y: 61, w: 10, h: 10, score: 0.3 },
  ];
  await detect.getByLabel('Predictions').setInputFiles({ name: 'p.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(preds)) });
  await detect.getByLabel('References').setInputFiles({ name: 'r.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(refs)) });
  await detect.getByRole('button', { name: 'Score detection' }).click();
  await expect(detect.getByText(/FROC score \(CPM\)/)).toBeVisible();
  // Every lesion is found by some prediction; at score 0.9 the second one is not.
  await expect(detect.getByText('Missed lesions at any threshold, all predictions kept (0)')).toBeVisible();
  await detect.getByRole('button', { name: 'Use operating point 0.90' }).click();
  await expect(detect.getByText('Missed lesions at score ≥ 0.90 (1)')).toBeVisible();
  await expect(detect.getByRole('table', { name: 'Missed lesions' })).toContainText('60');
  await expect(detect.getByRole('table', { name: 'Detection operating points' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('the runtime log is summarised by model and environment, with failures', async ({ page }) => {
  const errors = trackErrors(page);
  const sample = (id: string, ok: boolean, totalMs: number, browser: string) => ({
    schema: 'tamias.runtime.v1',
    id,
    at: '2026-12-07T10:00:00.000Z',
    model: { name: 'Seg', version: '1', sha256: 'h' },
    ok,
    ...(ok ? {} : { error: 'out of memory' }),
    provider: 'wasm',
    timings: { loadMs: 120, inferMs: 800, renderMs: 40, totalMs },
    env: { browser, browserVersion: '131', os: 'Linux' },
  });
  const log = [sample('a', true, 1000, 'Chrome'), sample('b', true, 1200, 'Chrome'), sample('c', false, 30, 'Chrome'), sample('d', true, 3000, 'Firefox')];
  await page.addInitScript((value) => localStorage.setItem('tamias.runtime.v1__u_local-default', value), JSON.stringify(log));
  await page.goto('/');
  await openWorkspace(page, 'Evaluate');
  await openBenchmarkPage(page, 'Analysis and governance');
  const table = page.getByRole('table', { name: 'Runtime by model and environment' });
  await expect(table.getByRole('row')).toHaveCount(3);
  const chrome = table.getByRole('row', { name: /Chrome 131/ });
  await expect(chrome).toContainText('1 (33%)');
  await expect(chrome).toContainText('1100');
  await expect(page.getByText(/4 runs logged, 1 failed/)).toBeVisible();
  expect(errors).toEqual([]);
});

test('Analysis points to Library for datasets; the old dataset block is gone', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto('/');
  await openWorkspace(page, 'Evaluate');
  await openBenchmarkPage(page, 'Analysis and governance');
  await expect(page.getByText('Datasets are in Library.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Dataset manifest' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Open datasets' }).click();
  await expect(page).toHaveURL(/#\/library\/datasets$/);
  await expect(page.getByRole('region', { name: 'Datasets', exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('the report has models, case-level outputs and runtime, prints, and each model gets an addendum', async ({ page }) => {
  const errors = trackErrors(page);
  const sample = {
    schema: 'tamias.runtime.v1',
    id: 'r1',
    at: '2026-12-07T10:00:00.000Z',
    model: { name: 'Alpha', version: 'imported', sha256: '' },
    ok: true,
    provider: 'wasm',
    timings: { loadMs: 90, inferMs: 700, totalMs: 900 },
    env: { browser: 'Chrome', browserVersion: '131', os: 'Linux' },
  };
  await page.addInitScript((value) => localStorage.setItem('tamias.runtime.v1__u_local-default', value), JSON.stringify([sample]));
  await page.goto('/');
  await openWorkspace(page, 'Evaluate');
  await openBenchmarkPage(page, 'Import results');
  const results = ['caseId,model,dice,hd95', 'c1,Alpha,0.91,3', 'c2,Alpha,0.62,7', 'c1,Beta,0.8,4'].join('\n');
  await page.getByLabel('Results file (.csv, .tsv or .xlsx)').setInputFiles({
    name: 'r.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(results),
  });
  await expect(page.getByText(/Imported 3 rows for 2 models/)).toBeVisible();

  await openBenchmarkPage(page, 'Leaderboard');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export report', exact: true }).click();
  const html = readFileSync(await (await download).path(), 'utf8');
  // The report opens with the Leaderboard's answer.
  expect(html).toContain('Too few cases to judge overlap: the models share 1 case.');
  for (const h of ['Case-level outputs', 'Runtime and environment']) expect(html).toContain(`<h2>${h}</h2>`);
  expect(html).toContain('<td>Alpha</td><td>c2</td><td>1</td><td>0.620</td>');
  expect(html).toContain('This report was made on');

  await page.getByRole('button', { name: 'Print or save as PDF' }).click();
  const frame = page.locator('iframe#tamias-print-frame');
  await expect(frame).toHaveAttribute('srcdoc', /Case-level outputs/);

  await openBenchmarkPage(page, 'Analysis and governance');
  const addendum = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download addendum' }).click();
  const md = readFileSync(await (await addendum).path(), 'utf8');
  expect(md).toContain('# Local results addendum: Alpha imported');
  expect(md).toContain('# Local results addendum: Beta imported');
  expect(md).toContain('| Chrome 131 · Linux · wasm | 1 | 0 | 90 | 700 | 900 | 900 |');
  expect(errors).toEqual([]);
});

test('governance locks the scored set, points to a frozen comparison for the bundle and drafts CLAIM 2024', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto('/');
  await openWorkspace(page, 'Evaluate');
  await openBenchmarkPage(page, 'Import results');
  const results = ['caseId,model,dice,hd95', 'c1,Alpha,0.91,3', 'c2,Alpha,0.62,7', 'c1,Beta,0.8,4'].join('\n');
  await page.getByLabel('Results file (.csv, .tsv or .xlsx)').setInputFiles({
    name: 'r.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(results),
  });
  await expect(page.getByText(/Imported 3 rows for 2 models/)).toBeVisible();
  await openBenchmarkPage(page, 'Analysis and governance');

  const lockDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download reference set' }).click();
  const lock = JSON.parse(readFileSync(await (await lockDownload).path(), 'utf8')) as { schema: string; caseCount: number; fingerprint: string };
  expect(lock).toMatchObject({ schema: 'tamias.datasetlock.v2', caseCount: 2 });

  // The bundle comes from a frozen comparison (#97); Analysis points there.
  await expect(page.getByRole('button', { name: 'Download bundle' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Open comparisons' })).toHaveAttribute('href', '#/evaluate');

  const claimDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Draft checklist' }).click();
  const md = readFileSync(await (await claimDownload).path(), 'utf8');
  expect(md).toContain('# CLAIM 2024 checklist: draft from TAMIAS');
  expect(md).toContain('Alpha imported: mean Dice 0.765 over 2 cases');
  await expect(page.getByText(/CLAIM 2024 draft: \d+ of \d+ topics pre-filled/)).toBeVisible();
  expect(errors).toEqual([]);
});
