import { expect, test, type Page } from '@playwright/test';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addModelSheet } from './fixtures/ohif';

/**
 * Foundation models in the browser, with the toy ONNX fixtures in examples/foundation
 * (built by scripts/build_foundation_fixtures.py). No network: every file comes from disk.
 * Models are added through the Add model sheet in Review › Radiology › Run, which loads
 * them there (Library, PR 13); the benchmark is Evaluate's "foundation encoders" type.
 */

const FX = 'examples/foundation';

/** Show a page without reloading (a reload unloads the models). */
const go = (page: Page, hash: string) => page.evaluate((h) => void (window.location.hash = h), hash);

/** Add a foundation model through the Add model sheet in Review › Run; it is loaded there. */
async function loadModel(page: Page, manifest: string, files: string[], name: string) {
  await page.getByTestId('radiology-run-picker').getByTestId('run-add-model').click();
  const sheet = addModelSheet(page);
  await sheet.getByTestId('model-files').setInputFiles([manifest, ...files].map((f) => join(FX, f)));
  await expect(sheet.getByTestId('model-check')).toContainText(name);
  await expect(sheet.getByTestId('foundation-license')).toContainText('Apache-2.0');
  await sheet.getByTestId('add-model-save').click();
  await expect(sheet).toBeHidden({ timeout: 60_000 });
  // The toast names the model as the runner does, with its precision ("… 1.0.0 (fp32)").
  await expect(page.getByRole('status').filter({ hasText: `Added ${name}` }).first()).toContainText('to Library.');
}

/** Evaluate › New comparison › Cases for "foundation encoders": the benchmark. */
const openBenchmark = (page: Page) => go(page, '#/evaluate/new/cases?kind=foundation');

test('toy encoders: load from local files, compare by kNN, probe and CKA', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/review/radiology/run');

  await loadModel(page, 'toy_encoder.json', ['toy_encoder.onnx'], 'Toy encoder A 1.0.0');
  await loadModel(page, 'toy_encoder_int8.json', ['toy_encoder_int8.onnx'], 'Toy encoder A 1.0.0-int8');
  await loadModel(page, 'toy_encoder_b.json', ['toy_encoder_b.onnx'], 'Toy encoder B 1.0.0');
  // The picker lists all three; the one added last is the one Run uses.
  const picker = page.getByTestId('radiology-run-picker');
  await expect(picker.getByTestId('run-picker-model').filter({ hasText: 'Toy encoder' })).toHaveCount(3);
  await expect(picker.locator('[aria-current="true"]')).toContainText('Toy encoder B');
  await picker.getByTestId('run-picker-model').filter({ hasText: /^Toy encoder A 1\.0\.0Image/ }).click();
  await expect(picker.locator('[aria-current="true"]')).toContainText('Toy encoder A 1.0.0');

  // Embeddings of a folder of images in Review › Run.
  const images = readdirSync(join(FX, 'images'))
    .filter((f) => f.endsWith('.png'))
    .map((f) => join(FX, 'images', f));
  await page.getByTestId('foundation-run-images').setInputFiles(join(FX, 'images'));
  await page.getByTestId('foundation-run-embed').click();
  const emb = page.getByTestId('foundation-embedding-results');
  await expect(emb).toContainText(`${images.length} images, 16 dimensions`);
  await expect(emb.locator('tbody tr')).toHaveCount(images.length);

  // Benchmark: all three encoders on the labelled set.
  await openBenchmark(page);
  const bench = page.getByTestId('foundation-benchmark-panel');
  // The page shows without a reload, so wait for its model list before ticking.
  await expect(bench.getByRole('checkbox', { name: /^Toy encoder/ })).toHaveCount(3);
  for (const box of await bench.locator('input[type="checkbox"]').all()) await box.check();
  await page.getByTestId('foundation-bench-images').setInputFiles(join(FX, 'images'));
  await page.getByTestId('foundation-bench-csv').setInputFiles(join(FX, 'images', 'labels.csv'));
  await page.getByTestId('foundation-bench-run').click();
  const results = page.getByTestId('foundation-bench-encoder-results');
  await expect(results).toContainText('24 images, 3 classes (bone, colon, lung)');
  // Leave-one-out kNN accuracy of each encoder matches the NumPy reference (k 5, cosine, τ 0.07, run with
  // onnxruntime on the same 24 patches): encoder A 24 of 24, its int8 copy 24 of 24, encoder B 22 of 24.
  await expect(results.getByTestId('foundation-bench-knn').first()).toHaveText('1.000');
  await expect(results.getByTestId('foundation-bench-knn')).toHaveText(['1.000', '1.000', '0.917']);
  await expect(results.getByTestId('foundation-bench-probe')).toHaveCount(3);
  await expect(results.getByTestId('foundation-bench-pooling').first()).toHaveText('none');
  const pairs = page.getByTestId('foundation-bench-pairs');
  await expect(pairs.locator('tbody tr')).toHaveCount(3);
  // A vs its int8 copy: same embedding space, so a per-image cosine is shown.
  await expect(pairs.locator('tbody tr').first()).toContainText('Toy encoder A 1.0.0 (fp32) vs Toy encoder A 1.0.0-int8');
  await expect(pairs.locator('tbody tr').first().locator('td').nth(2)).toContainText('min');
  expect(errors).toEqual([]);
});

test('toy JEPA: latent prediction error on a short clip', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/review/radiology/run');
  await loadModel(page, 'toy_jepa.json', ['toy_jepa_encoder.onnx', 'toy_jepa_predictor.onnx'], 'Toy JEPA 1.0.0');
  await page.getByTestId('foundation-run-images').setInputFiles(join(FX, 'clip'));
  await page.getByTestId('foundation-run-world').click();
  const res = page.getByTestId('foundation-worldmodel-results');
  await expect(res).toContainText('no target leakage');
  await expect(res).toContainText('context-only');
  await expect(page.getByTestId('foundation-latent-l1')).toHaveText(/^\d+\.\d{4}$/);

  // Benchmark mode: one latent-prediction record per target step, exportable as NDJSON.
  await openBenchmark(page);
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

test('non-commercial licence: download and files wait for the acknowledgement', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Nothing may be fetched from the hub: this test only checks the buttons.
  await page.route('**/huggingface.co/**', (r) => r.abort());
  await page.goto('/#/library/models');
  const sheet = addModelSheet(page);
  const openDownload = async () => {
    await page.getByTestId('library-add').click();
    await sheet.getByRole('radio', { name: 'Download' }).click();
    await sheet.getByTestId('foundation-recommended').selectOption('vjepa2-vitl-encoder');
  };
  await openDownload();
  await expect(sheet.getByTestId('foundation-license')).toContainText('CC-BY-NC-4.0');
  const ack = sheet.getByTestId('foundation-license-ack');
  const hub = sheet.getByTestId('foundation-load-hub');
  await expect(ack).not.toBeChecked();
  await expect(sheet.getByTestId('foundation-manifest-summary')).toContainText(
    'I will use this model only for non-commercial research (licence: CC-BY-NC-4.0)',
  );
  await expect(hub).toBeDisabled();
  await ack.check();
  await expect(hub).toBeEnabled();
  // Kept for the profile across a reload.
  await page.reload();
  await openDownload();
  await expect(ack).toBeChecked();
  await expect(hub).toBeEnabled();
  // Withdrawing it closes the path again; a model under a permissive licence asks nothing.
  await ack.uncheck();
  await expect(hub).toBeDisabled();
  await sheet.getByRole('radio', { name: 'From files' }).click();
  await sheet.getByTestId('model-files').setInputFiles([join(FX, 'toy_encoder.json'), join(FX, 'toy_encoder.onnx')]);
  await expect(sheet.getByTestId('foundation-license')).toContainText('Apache-2.0');
  await expect(sheet.getByTestId('foundation-license-ack')).toHaveCount(0);
  await expect(sheet.getByTestId('add-model-save')).toBeEnabled();
  expect(errors).toEqual([]);
});

test('object hallucination mode: settings and what Run still needs', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/evaluate/new/cases?kind=foundation');
  const bench = page.getByTestId('foundation-benchmark-panel');
  await page.getByTestId('foundation-bench-mode-hallucination').click();
  await expect(page.getByTestId('foundation-bench-hallucination-settings')).toBeVisible();
  await expect(bench).toContainText('No vision-language model loaded');
  // All three POPE sampling strategies are on by default; the medical vocabulary is the default.
  for (const s of ['random', 'popular', 'adversarial']) await expect(page.getByTestId(`foundation-bench-pope-${s}`)).toBeChecked();
  await expect(page.getByTestId('foundation-bench-vocabulary')).toHaveValue('medical');
  await page.getByTestId('foundation-bench-vocabulary').selectOption('custom');
  await expect(page.getByTestId('foundation-bench-vocabulary-file')).toBeAttached();
  // With no model loaded the empty state stands in for Run.
  await expect(page.getByTestId('foundation-bench-run')).toHaveCount(0);
  expect(errors).toEqual([]);
});

/**
 * Florence-2 end to end, skipped unless E2E_FLORENCE points at a folder with the files of
 * onnx-community/Florence-2-base-ft (q8: config and tokenizer files plus
 * onnx/{embed_tokens,vision_encoder,encoder_model,decoder_model_merged}_quantized.onnx) and a
 * tamias-manifest.json (the catalogue entry's manifest). Checks the task runner and the
 * hallucination benchmark on the toy images, not the quality of the output.
 */
const FLORENCE = process.env.E2E_FLORENCE;
test('Florence-2: tasks and the hallucination benchmark (opt-in)', async ({ page }, info) => {
  test.skip(!FLORENCE, 'set E2E_FLORENCE to a Florence-2 model folder to run');
  test.setTimeout(1_800_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/review/radiology/run');
  await page.getByTestId('radiology-run-picker').getByTestId('run-add-model').click();
  const sheet = addModelSheet(page);
  await sheet.getByTestId('model-files').setInputFiles(join(FLORENCE!, 'tamias-manifest.json'));
  await sheet.getByTestId('model-folder').setInputFiles(FLORENCE!);
  await sheet.getByTestId('add-model-save').click();
  const failed = sheet.getByRole('alert');
  await expect.poll(async () => (await sheet.isHidden()) || (await failed.isVisible()), { timeout: 600_000 }).toBe(true);
  if (await failed.isVisible()) throw new Error(`Load failed: ${await failed.innerText()}`);

  await page.getByTestId('foundation-run-images').setInputFiles(join(FX, 'images'));
  await page.getByTestId('foundation-florence-run').click();
  const text = page.getByTestId('foundation-florence-text-output');
  await expect(text).not.toBeEmpty({ timeout: 600_000 });
  console.log(`Florence-2 caption: ${await text.innerText()}`);
  await page.getByTestId('foundation-florence-task').selectOption('<OD>');
  await page.getByTestId('foundation-florence-run').click();
  await expect(page.getByTestId('foundation-florence-boxes')).toBeVisible({ timeout: 600_000 });

  // Two images with made-up object lists: the tables and records must come out.
  const objects = info.outputPath('objects.csv');
  writeFileSync(objects, 'image,objects\nlung_00.png,person;dog\nbone_00.png,car\n');
  await go(page, '#/evaluate/new/cases?kind=foundation');
  const bench = page.getByTestId('foundation-benchmark-panel');
  await page.getByTestId('foundation-bench-mode-hallucination').click();
  for (const box of await bench.locator('[data-testid^="foundation-bench-model-"]').all()) await box.check();
  await page.getByTestId('foundation-bench-vocabulary').selectOption('coco');
  await page.getByTestId('foundation-bench-images').setInputFiles(join(FX, 'images'));
  await page.getByTestId('foundation-bench-csv').setInputFiles(objects);
  await page.getByTestId('foundation-bench-run').click();
  const res = page.getByTestId('foundation-bench-hallucination-results');
  await expect(res).toBeVisible({ timeout: 900_000 });
  await expect(res).toContainText('2 images');
  await expect(page.getByTestId('foundation-bench-pope').locator('tbody tr')).toHaveCount(3);
  await expect(page.getByTestId('foundation-bench-pope')).toContainText('derived');
  console.log(await res.innerText());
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
  await page.goto('/#/review/radiology/run');
  await page.getByTestId('radiology-run-picker').getByTestId('run-add-model').click();
  const sheet = addModelSheet(page);
  await sheet.getByTestId('model-files').setInputFiles(join(REAL!, 'tamias-manifest.json'));
  // A folder pick keeps sub-folder paths (onnx/…), which Transformers.js folders need.
  await sheet.getByTestId('model-folder').setInputFiles(REAL!);
  page.on('console', (m) => console.log(`[browser ${m.type()}] ${m.text()}`));
  // A non-commercial model (e.g. the V-JEPA 2 ONNX mirror) loads only after the acknowledgement.
  const ack = sheet.getByTestId('foundation-license-ack');
  if (await ack.isVisible()) await ack.check();
  await sheet.getByTestId('add-model-save').click();
  const failed = sheet.getByRole('alert');
  await expect.poll(async () => (await sheet.isHidden()) || (await failed.isVisible()), { timeout: 600_000 }).toBe(true);
  if (await failed.isVisible()) throw new Error(`Load failed: ${await failed.innerText()}`);
  const world = page.getByTestId('foundation-run-world');
  // A world model (for example a scripts/vjepa2 export) reads a clip; the others a folder of images.
  await page.getByTestId('foundation-run-images').setInputFiles(join(FX, (await world.isVisible()) ? 'clip' : 'images'));
  const embed = page.getByTestId('foundation-run-embed');
  const ask = page.getByTestId('foundation-run-ask');
  if (await world.isVisible()) {
    await world.click();
    const res = page.getByTestId('foundation-worldmodel-results');
    await expect(res).toContainText('context-only', { timeout: 600_000 });
    console.log(await res.innerText());
  } else if (await embed.isVisible()) {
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
