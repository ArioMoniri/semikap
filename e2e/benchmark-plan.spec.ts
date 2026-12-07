import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

/**
 * Benchmarking-plan features (docs/benchmark/PLAN_STATUS.md): the model record and
 * browser-runtime check, the classification threshold table, the detection FROC
 * score and missed lesions.
 */

async function openWorkspace(page: Page, name: 'Benchmark' | 'Models'): Promise<void> {
  await page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name }).click();
}

async function openBenchmarkPage(page: Page, name: string): Promise<void> {
  await page.getByRole('navigation', { name: 'Benchmark' }).getByRole('button', { name: new RegExp(`^${name}`) }).click();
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
  await openWorkspace(page, 'Models');
  await page.getByRole('button', { name: 'Add model' }).first().click();
  await page.getByLabel('ONNX file').setInputFiles({
    name: 'threshold_seg.onnx',
    mimeType: 'application/octet-stream',
    buffer: readFileSync('examples/threshold_seg.onnx'),
  });
  await page.getByLabel('Manifest JSON').setInputFiles({
    name: 'threshold_seg.json',
    mimeType: 'application/json',
    buffer: readFileSync('examples/threshold_seg.json'),
  });
  await page.getByRole('button', { name: 'Add model' }).last().click();
  await expect(page.getByText(/Browser runtime: WASM ok, WebGPU ok/)).toBeVisible();

  await page.getByRole('button', { name: 'Intensity-Threshold-Test' }).click();
  const check = page.getByLabel('Browser runtime check');
  await expect(check).toContainText('WASM: ok');
  await expect(check).toContainText('Precision: inputs float32');
  await expect(page.getByText('voxels [1×1×z×y×x] float32')).toBeVisible();

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download model record' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('model-record-Intensity-Threshold-Test-1.0.0.json');
  const record = JSON.parse(readFileSync(await file.path(), 'utf8')) as { schema: string; task: string; onnx: { opset: number } };
  expect(record).toMatchObject({ schema: 'tamias.modelrecord.v1', task: 'segmentation', onnx: { opset: 13 } });
  expect(errors).toEqual([]);
});

test('classification shows a threshold table whose Youden row moves the threshold', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto('/');
  await openWorkspace(page, 'Benchmark');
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
  await expect(table).toContainText('0.450 (highest Youden J)');
  await table.getByRole('button', { name: 'Use threshold 0.45' }).click();
  await expect(classify.getByText('Threshold 0.45', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('detection reports the FROC score and lists missed lesions', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto('/');
  await openWorkspace(page, 'Benchmark');
  await openBenchmarkPage(page, 'Classification and detection');
  const detect = page.getByRole('region', { name: 'Detection', exact: true });
  const refs = [
    { caseId: 'a', x: 10, y: 10, w: 20, h: 20 },
    { caseId: 'a', x: 60, y: 60, w: 10, h: 10 },
  ];
  const preds = [{ caseId: 'a', x: 11, y: 11, w: 20, h: 20, score: 0.9 }, { caseId: 'a', x: 100, y: 100, w: 5, h: 5, score: 0.4 }];
  await detect.getByLabel('Predictions').setInputFiles({ name: 'p.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(preds)) });
  await detect.getByLabel('References').setInputFiles({ name: 'r.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(refs)) });
  await detect.getByRole('button', { name: 'Score detection' }).click();
  await expect(detect.getByText(/FROC score \(CPM\)/)).toBeVisible();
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
  await openWorkspace(page, 'Benchmark');
  await openBenchmarkPage(page, 'Analysis and governance');
  const table = page.getByRole('table', { name: 'Runtime by model and environment' });
  await expect(table.getByRole('row')).toHaveCount(3);
  const chrome = table.getByRole('row', { name: /Chrome 131/ });
  await expect(chrome).toContainText('1 (33%)');
  await expect(chrome).toContainText('1100');
  await expect(page.getByText(/4 runs logged, 1 failed/)).toBeVisible();
  expect(errors).toEqual([]);
});
