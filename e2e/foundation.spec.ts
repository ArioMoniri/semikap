import { expect, test, type Page } from '@playwright/test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Foundation models in the browser, with the toy ONNX fixtures in examples/foundation
 * (built by scripts/build_foundation_fixtures.py). No network: every file comes from disk.
 */

const FX = 'examples/foundation';

async function loadModel(page: Page, manifest: string, files: string[], name: string) {
  await page.getByTestId('foundation-manifest-input').setInputFiles(join(FX, manifest));
  await expect(page.getByTestId('foundation-manifest-summary')).toContainText(name);
  await expect(page.getByTestId('foundation-license')).toContainText('Apache-2.0');
  await page.getByTestId('foundation-model-files').setInputFiles(files.map((f) => join(FX, f)));
  await page.getByTestId('foundation-load-files').click();
  await expect(page.getByTestId('foundation-load-notice')).toContainText(`${name}`);
}

test('toy encoders: load from local files, compare by kNN, probe and CKA', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/foundation');
  await expect(page.getByTestId('foundation-panel')).toBeVisible();

  await loadModel(page, 'toy_encoder.json', ['toy_encoder.onnx'], 'Toy encoder A 1.0.0');
  await loadModel(page, 'toy_encoder_int8.json', ['toy_encoder_int8.onnx'], 'Toy encoder A 1.0.0-int8');
  await loadModel(page, 'toy_encoder_b.json', ['toy_encoder_b.onnx'], 'Toy encoder B 1.0.0');
  await expect(page.getByTestId('foundation-loaded-models').locator('tbody tr')).toHaveCount(3);
  // Headless Chromium grants no WebGPU adapter: the device actually used is shown.
  await expect(page.getByTestId('foundation-model-device').first()).toHaveText('wasm');

  // Embeddings of a folder of images in the model panel.
  const images = readdirSync(join(FX, 'images'))
    .filter((f) => f.endsWith('.png'))
    .map((f) => join(FX, 'images', f));
  await page.getByTestId('foundation-run-images').setInputFiles(join(FX, 'images'));
  await page.getByTestId('foundation-run-embed').click();
  const emb = page.getByTestId('foundation-embedding-results');
  await expect(emb).toContainText(`${images.length} images, 16 dimensions`);
  await expect(emb.locator('tbody tr')).toHaveCount(images.length);

  // Benchmark: all three encoders on the labelled set.
  const bench = page.getByTestId('foundation-benchmark-panel');
  for (const box of await bench.locator('input[type="checkbox"]').all()) await box.check();
  await page.getByTestId('foundation-bench-images').setInputFiles(join(FX, 'images'));
  await page.getByTestId('foundation-bench-csv').setInputFiles(join(FX, 'images', 'labels.csv'));
  await page.getByTestId('foundation-bench-run').click();
  const results = page.getByTestId('foundation-bench-encoder-results');
  await expect(results).toContainText('24 images, 3 classes (central, left, upper)');
  // Leave-one-out kNN accuracy of encoder A matches the NumPy reference (22 of 24).
  await expect(results.getByTestId('foundation-bench-knn').first()).toHaveText('0.917');
  await expect(results.getByTestId('foundation-bench-probe')).toHaveCount(3);
  await expect(results.getByTestId('foundation-bench-pooling').first()).toHaveText('none');
  const pairs = page.getByTestId('foundation-bench-pairs');
  await expect(pairs.locator('tbody tr')).toHaveCount(3);
  // A vs its int8 copy: same embedding space, so a per-image cosine is shown.
  await expect(pairs.locator('tbody tr').first()).toContainText('Toy encoder A 1.0.0 (fp32) vs Toy encoder A 1.0.0-int8 (int8)');
  await expect(pairs.locator('tbody tr').first().locator('td').nth(2)).toContainText('min');
  expect(errors).toEqual([]);
});

test('toy JEPA: latent prediction error on a short clip', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/foundation');
  await loadModel(page, 'toy_jepa.json', ['toy_jepa_encoder.onnx', 'toy_jepa_predictor.onnx'], 'Toy JEPA 1.0.0');
  await page.getByTestId('foundation-run-images').setInputFiles(join(FX, 'clip'));
  await page.getByTestId('foundation-run-world').click();
  const res = page.getByTestId('foundation-worldmodel-results');
  await expect(res).toContainText('no target leakage');
  await expect(res).toContainText('context-only');
  await expect(page.getByTestId('foundation-latent-l1')).toHaveText(/^\d+\.\d{4}$/);

  // Benchmark mode: one latent-prediction record per target step, exportable as NDJSON.
  const bench = page.getByTestId('foundation-benchmark-panel');
  await bench.getByRole('button', { name: 'World models: clip' }).click();
  for (const box of await bench.locator('input[type="checkbox"]').all()) await box.check();
  await page.getByTestId('foundation-bench-images').setInputFiles(join(FX, 'clip'));
  await page.getByTestId('foundation-bench-run').click();
  await expect(page.getByTestId('foundation-bench-world-results').locator('tbody tr')).toHaveCount(1);
  const download = page.waitForEvent('download');
  await bench.getByRole('button', { name: 'Export NDJSON' }).click();
  const lines = (await (await download).createReadStream())
    .toArray()
    .then((chunks) => Buffer.concat(chunks).toString('utf8').trim().split('\n'));
  const recs = (await lines).map((l) => JSON.parse(l) as { task: string; foundation: { kind: string; higherIsBetter: boolean } });
  expect(recs.length).toBeGreaterThan(0);
  expect(recs.every((r) => r.task === 'world-model' && r.foundation.kind === 'latent-prediction' && !r.foundation.higherIsBetter)).toBe(true);
  expect(errors).toEqual([]);
});

/**
 * Manual check with a real Hugging Face model folder, skipped unless
 * FOUNDATION_REAL_MODEL_DIR points at a folder holding the model files and a
 * tamias.foundation.v1 manifest named tamias-manifest.json (see docs/FOUNDATION_MODELS.md).
 */
const REAL = process.env.FOUNDATION_REAL_MODEL_DIR;
test('real model folder (manual)', async ({ page }) => {
  test.skip(!REAL, 'set FOUNDATION_REAL_MODEL_DIR to run');
  test.setTimeout(900_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/foundation');
  await page.getByTestId('foundation-manifest-input').setInputFiles(join(REAL!, 'tamias-manifest.json'));
  // A folder pick keeps sub-folder paths (onnx/…), which Transformers.js folders need.
  await page.getByTestId('foundation-model-folder').setInputFiles(REAL!);
  page.on('console', (m) => console.log(`[browser ${m.type()}] ${m.text()}`));
  await page.getByTestId('foundation-load-files').click();
  const loaded = page.getByTestId('foundation-load-notice');
  const failed = page.getByTestId('foundation-panel').getByRole('alert');
  await expect(loaded.or(failed)).toBeVisible({ timeout: 600_000 });
  if (await failed.isVisible()) throw new Error(`Load failed: ${await failed.innerText()}`);
  console.log(await loaded.innerText());
  await page.getByTestId('foundation-run-images').setInputFiles(join(FX, 'images'));
  const embed = page.getByTestId('foundation-run-embed');
  const ask = page.getByTestId('foundation-run-ask');
  if (await embed.isVisible()) {
    await embed.click();
    await expect(page.getByTestId('foundation-embedding-results')).toContainText('24 images', { timeout: 600_000 });
    console.log(await page.getByTestId('foundation-embedding-results').locator('div').first().innerText());
  } else if (await ask.isVisible()) {
    await ask.click();
    await expect(page.getByTestId('foundation-vlm-info')).toContainText('tokens', { timeout: 600_000 });
    console.log(await page.getByTestId('foundation-vlm-answer').innerText());
    console.log(await page.getByTestId('foundation-vlm-info').innerText());
  }
  expect(errors).toEqual([]);
});
