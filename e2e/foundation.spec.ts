import { expect, test, type Page } from '@playwright/test';
import { readdirSync, writeFileSync } from 'node:fs';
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
  await page.goto('/#/library/foundation');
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
  await expect(pairs.locator('tbody tr').first()).toContainText('Toy encoder A 1.0.0 (fp32) vs Toy encoder A 1.0.0-int8');
  await expect(pairs.locator('tbody tr').first().locator('td').nth(2)).toContainText('min');
  expect(errors).toEqual([]);
});

test('toy JEPA: latent prediction error on a short clip', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/library/foundation');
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

test('non-commercial licence: every load path waits for the acknowledgement', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Nothing may be fetched from the hub: this test only checks the buttons.
  await page.route('**/huggingface.co/**', (r) => r.abort());
  await page.goto('/#/library/foundation');
  await page.getByTestId('foundation-recommended').selectOption('vjepa2-vitl-encoder');
  await expect(page.getByTestId('foundation-license')).toContainText('CC-BY-NC-4.0');
  await page.getByTestId('foundation-model-files').setInputFiles(join(FX, 'toy_encoder.onnx'));
  const ack = page.getByTestId('foundation-license-ack');
  const buttons = ['foundation-load-files', 'foundation-load-hub', 'foundation-load-cache'].map((id) => page.getByTestId(id));
  await expect(ack).not.toBeChecked();
  await expect(page.getByTestId('foundation-manifest-summary')).toContainText(
    'I will use this model only for non-commercial research (licence: CC-BY-NC-4.0)',
  );
  for (const b of buttons) await expect(b).toBeDisabled();
  await ack.check();
  for (const b of buttons) await expect(b).toBeEnabled();
  // Kept for the profile across a reload.
  await page.reload();
  await page.getByTestId('foundation-recommended').selectOption('vjepa2-vitl-encoder');
  await expect(page.getByTestId('foundation-license-ack')).toBeChecked();
  await expect(page.getByTestId('foundation-load-hub')).toBeEnabled();
  // Withdrawing it closes the paths again; a model under a permissive licence asks nothing.
  await page.getByTestId('foundation-license-ack').uncheck();
  await expect(page.getByTestId('foundation-load-cache')).toBeDisabled();
  await page.getByTestId('foundation-manifest-input').setInputFiles(join(FX, 'toy_encoder.json'));
  await expect(page.getByTestId('foundation-license')).toContainText('Apache-2.0');
  await expect(page.getByTestId('foundation-license-ack')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('object hallucination mode: settings and what Run still needs', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/library/foundation');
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
  await page.goto('/#/library/foundation');
  await page.getByTestId('foundation-manifest-input').setInputFiles(join(FLORENCE!, 'tamias-manifest.json'));
  await page.getByTestId('foundation-model-folder').setInputFiles(FLORENCE!);
  await page.getByTestId('foundation-load-files').click();
  const loaded = page.getByTestId('foundation-load-notice');
  const failed = page.getByTestId('foundation-panel').getByRole('alert');
  await expect(loaded.or(failed)).toBeVisible({ timeout: 600_000 });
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
  writeFileSync(objects, 'image,objects\ncentral_00.png,person;dog\nleft_00.png,car\n');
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
  await page.goto('/#/library/foundation');
  await page.getByTestId('foundation-manifest-input').setInputFiles(join(REAL!, 'tamias-manifest.json'));
  // A folder pick keeps sub-folder paths (onnx/…), which Transformers.js folders need.
  await page.getByTestId('foundation-model-folder').setInputFiles(REAL!);
  page.on('console', (m) => console.log(`[browser ${m.type()}] ${m.text()}`));
  // A non-commercial model (e.g. the V-JEPA 2 ONNX mirror) loads only after the acknowledgement.
  const ack = page.getByTestId('foundation-license-ack');
  if (await ack.isVisible()) await ack.check();
  await page.getByTestId('foundation-load-files').click();
  const loaded = page.getByTestId('foundation-load-notice');
  const failed = page.getByTestId('foundation-panel').getByRole('alert');
  await expect(loaded.or(failed)).toBeVisible({ timeout: 600_000 });
  if (await failed.isVisible()) throw new Error(`Load failed: ${await failed.innerText()}`);
  console.log(await loaded.innerText());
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
