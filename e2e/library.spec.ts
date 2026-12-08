import { readFileSync } from 'node:fs';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { addModelInReview, addModelInSheet, addModelSheet, dropFiles, example, ohifFrame, waitForViewer, type DropFile } from './fixtures/ohif';

/**
 * Library (UX spec §3.5, PR 13): one list of task and foundation models, one
 * Add model sheet used everywhere (with the ONNX check shown before saving),
 * Review's Run picker reading Library, "Try on the open series" for the
 * bundled toy encoders with no host but the app's own, removing a model with
 * what uses it named, and the old Foundation links.
 */

const library = (page: Page) => page.getByRole('main', { name: 'Library' });
const details = (page: Page) => page.getByRole('complementary', { name: 'Details' });

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

/** Refuse and record every request that leaves the app's origin. */
async function blockOtherOrigins(context: BrowserContext, origin: string): Promise<string[]> {
  const external: string[] = [];
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (/^(https?|wss?):/.test(url) && new URL(url).origin !== origin) {
      external.push(url);
      return route.abort('internetdisconnected');
    }
    return route.continue();
  });
  return external;
}

const THRESHOLD = JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8')) as { name: string; version: string };

test('a model added through the sheet, with its check shown, is in Library, the Run picker and Evaluate', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/#/library/models');
  await expect(library(page).getByText('No models yet')).toBeVisible();

  await library(page).getByTestId('library-add').click();
  const sheet = addModelSheet(page);
  await expect(sheet).toBeVisible();
  // The model alone: the check says what is missing; Add stays off.
  await sheet.getByTestId('model-files').setInputFiles('examples/threshold_seg.onnx');
  await expect(sheet.getByTestId('model-check')).toContainText('Now add its manifest');
  await expect(sheet.getByTestId('add-model-save')).toBeDisabled();
  // Then its manifest: the ONNX check runs before anything is saved.
  await sheet.getByTestId('model-files').setInputFiles('examples/threshold_seg.json');
  const check = sheet.getByTestId('model-check');
  await expect(check).toContainText(THRESHOLD.name);
  await expect(check).toContainText('Inputs, outputs and labels look right');
  await expect(check).toContainText('Runs in this browser');
  await sheet.getByTestId('add-model-save').click();
  await expect(sheet).toBeHidden();
  await expect(page.getByText(`Added ${THRESHOLD.name} to Library.`)).toBeVisible();

  // Library: the row and its Details.
  const row = library(page).getByTestId('library-row').filter({ hasText: THRESHOLD.name });
  await expect(row).toHaveCount(1);
  await row.getByRole('button', { name: THRESHOLD.name }).click();
  await expect(details(page).getByTestId('model-details')).toContainText(`Version ${THRESHOLD.version}`);
  await expect(details(page)).toContainText('Browser storage on this device');
  await expect(details(page).getByRole('button', { name: /ONNX check/ })).toContainText('Passed');

  // Review › Radiology › Run lists it; choosing it loads it.
  await page.goto('/#/review/radiology/run');
  await waitForViewer(page);
  const picker = page.getByTestId('radiology-run-picker');
  await expect(picker.getByTestId('run-picker-model').filter({ hasText: THRESHOLD.name })).toBeVisible();
  await expect(picker.getByText('Cached models')).toHaveCount(0);
  await picker.getByTestId('run-picker-model').filter({ hasText: THRESHOLD.name }).click();
  await expect(picker.getByTestId('run-picker-model').filter({ hasText: THRESHOLD.name })).toHaveAttribute('aria-current', 'true');

  // Evaluate › New comparison › step 3 (run on images) offers it.
  await page.goto('/#/evaluate/new/cases?kind=segmentation&source=images');
  const setup = page.getByRole('region', { name: 'New comparison' });
  await setup.getByRole('button', { name: 'Images', exact: true }).setInputFiles('examples/CT_AVM.nii.gz');
  await setup.getByRole('button', { name: 'Reference masks', exact: true }).setInputFiles('examples/CT_AVM.nii.gz');
  await setup.getByRole('button', { name: /^Next: choose the models/ }).click();
  await expect(page).toHaveURL(/#\/evaluate\/new\/models/);
  await expect(setup.getByRole('checkbox', { name: new RegExp(`^${THRESHOLD.name}`) })).toBeVisible();
  await expect(setup.getByTestId('evaluate-add-model')).toBeVisible();
  expect(errors).toEqual([]);
});

test('a broken file can still be added after the check says so', async ({ page }) => {
  await page.goto('/#/library/models');
  await library(page).getByTestId('library-add').click();
  const manifest = JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8')) as Record<string, unknown>;
  delete manifest.sha256;
  manifest.name = 'Broken model';
  const files: DropFile[] = [
    { name: 'broken.onnx', base64: Buffer.from('this is not an ONNX model').toString('base64') },
    { name: 'broken.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') },
  ];
  const sheet = addModelSheet(page);
  await expect(sheet).toBeVisible();
  await dropFiles(sheet.getByTestId('model-dropzone'), files);
  await expect(sheet.getByTestId('model-check')).toContainText('Broken model');
  await expect(sheet.getByTestId('add-model-save')).toHaveText('Add anyway');
  await sheet.getByTestId('add-model-save').click();
  await expect(library(page).getByTestId('library-row').filter({ hasText: 'Broken model' })).toContainText('Problems found');
  // Review's picker says so too, before it is run.
  await page.evaluate(() => void (window.location.hash = '#/review/radiology/run'));
  await expect(page.getByTestId('radiology-run-picker').getByTestId('run-picker-model').filter({ hasText: 'Broken model' })).toContainText(
    'Problems found'
  );
});

test.describe('with no third-party hosts', () => {
  test.use({ serviceWorkers: 'block' });
  test.setTimeout(240_000);

  test('the toy encoders: "Try on the open series" embeds the open series in Review', async ({ page, context, baseURL }) => {
    const external = await blockOtherOrigins(context, new URL(baseURL!).origin);
    const errors = watchErrors(page);
    // Open the bundled example series first.
    await page.goto('/#/review/radiology/open');
    await waitForViewer(page);
    await page.getByRole('radio', { name: 'Examples' }).click();
    await page.getByRole('button', { name: 'Open the example' }).click();
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('synthetic_ct.nii.gz', { timeout: 120_000 });

    // Library, filtered to foundation models (Home's "Try a foundation model").
    await page.goto('/#/library/models?kind=foundation');
    await expect(library(page).getByRole('button', { name: /^Encoders/, pressed: true })).toBeVisible();
    await library(page).getByRole('button', { name: 'Add the example models' }).click();
    const toy = library(page).getByTestId('library-row').filter({ hasText: 'Toy encoder A (toy demo)' });
    await expect(toy).toHaveCount(1);
    // The filter keeps task models out of the list.
    await expect(library(page).getByTestId('library-row').filter({ hasText: 'Threshold' })).toHaveCount(0);
    await toy.getByRole('button', { name: 'Toy encoder A (toy demo)' }).click();
    await expect(details(page)).toContainText('Comes with the app');
    await expect(details(page).getByRole('link', { name: 'Compare encoders in Evaluate' })).toHaveAttribute(
      'href',
      '#/evaluate/new/cases?kind=foundation'
    );
    await details(page).getByRole('button', { name: 'Try on the open series' }).click();

    await expect(page).toHaveURL(/#\/review\/radiology\/run$/);
    const emb = page.getByTestId('foundation-embedding-results');
    await expect(emb).toContainText(/Toy encoder A \(toy demo\) 1\.0\.0 \(fp32\): \d+ images, 16 dimensions/, { timeout: 120_000 });
    await expect(page.getByTestId('radiology-run-picker').locator('[aria-current="true"]')).toContainText('Toy encoder A (toy demo)');
    expect(external).toEqual([]);
    expect(errors).toEqual([]);
  });
});

test('removing a model names the comparisons that use it; they keep their results', async ({ page }) => {
  const errors = watchErrors(page);
  // A saved comparison of nnUNet-3d and UNet-baseline (the import example).
  await page.goto('/#/evaluate/new/type');
  const setup = page.getByRole('region', { name: 'New comparison' });
  await setup.getByRole('radio', { name: /^Segmentation/ }).check();
  await setup.getByRole('button', { name: /^Next: choose the cases/ }).click();
  await setup.getByRole('radio', { name: /^Import results/ }).check();
  await setup.getByRole('button', { name: 'Load example' }).click();
  // The example's results are chosen (the option value is the result set's id).
  await expect(setup.getByRole('combobox', { name: 'Results to compare' }).locator('option:checked')).toHaveText(/segmentation-results\.csv/);
  await setup.getByRole('button', { name: /^Next: choose the models/ }).click();
  await setup.getByRole('checkbox', { name: /^nnUNet-3d/ }).check();
  await setup.getByRole('checkbox', { name: /^UNet-baseline/ }).check();
  await setup.getByRole('button', { name: /^Next: review and run/ }).click();
  await setup.getByRole('button', { name: /^Run comparison/ }).click();
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+\/summary$/);

  // A model with the same name, added in Library.
  const manifest = JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8')) as Record<string, unknown>;
  manifest.name = 'nnUNet-3d';
  await page.goto('/#/library/models');
  await library(page).getByTestId('library-add').click();
  await addModelInSheet(page, [
    example('threshold_seg.onnx'),
    { name: 'nnunet.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') },
  ]);
  await library(page).getByRole('button', { name: 'nnUNet-3d' }).click();
  await details(page).getByTestId('library-remove').click();
  const confirm = page.getByRole('alertdialog', { name: 'Remove nnUNet-3d?' });
  await expect(confirm.getByTestId('library-remove-usage')).toHaveText(
    'Used by comparison “nnUNet-3d vs UNet-baseline”. They keep their results.'
  );
  await confirm.getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('Removed nnUNet-3d from Library.')).toBeVisible();
  await expect(library(page).getByText('No models yet')).toBeVisible();

  // The comparison is still there.
  await page.goto('/#/evaluate');
  await expect(page.getByRole('region', { name: 'Comparisons', exact: true }).getByRole('row', { name: /nnUNet-3d vs UNet-baseline/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test('old Foundation links open Library filtered to foundation models', async ({ page }) => {
  await page.goto('/#/library/models');
  await library(page).getByRole('button', { name: 'Add the example models' }).click();
  await expect(library(page).getByTestId('library-row')).toHaveCount(4);
  for (const old of ['/#/foundation', '/#/library/foundation', '/#/models/foundation']) {
    await page.goto(old);
    await expect(library(page)).toBeVisible();
    await expect(page).toHaveURL(/#\/library\/models\?kind=foundation$/);
    await expect(library(page).getByRole('button', { name: /^Encoders/, pressed: true })).toBeVisible();
    await expect(library(page).getByRole('button', { name: /^Vision-language/, pressed: true })).toBeVisible();
  }
  await expect(library(page).getByTestId('library-row')).toHaveCount(2);
  // The chips change the address; All clears it.
  await library(page).getByRole('button', { name: /^All/ }).click();
  await expect(page).toHaveURL(/#\/library\/models$/);
  await library(page).getByRole('button', { name: /^Segmentation/ }).click();
  await expect(page).toHaveURL(/#\/library\/models\?kind=segmentation$/);
});

/** The threshold test model under another manifest (name, version, modality). */
function thresholdAs(o: Record<string, unknown>, file: string): DropFile {
  const base = JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8')) as Record<string, unknown>;
  return { name: file, base64: Buffer.from(JSON.stringify({ ...base, ...o })).toString('base64') };
}

async function switchProfile(page: Page, to: { create: string } | { open: string }): Promise<void> {
  await page.getByRole('button', { name: /^Profile: / }).click();
  const profiles = page.getByRole('dialog', { name: 'Profiles' });
  if ('create' in to) {
    await profiles.getByLabel('New profile name').fill(to.create);
    await profiles.getByRole('button', { name: 'Create profile' }).click();
  } else {
    await profiles.getByRole('button', { name: to.open, exact: true }).click();
  }
  await expect(page.getByRole('button', { name: `Profile: ${'create' in to ? to.create : to.open}` })).toBeVisible();
}

test('two profiles add the same file with different manifests; each runs its own', async ({ page }) => {
  const errors = watchErrors(page);
  page.on('dialog', (d) => void d.accept());
  await page.goto('/#/library/models');
  await library(page).getByTestId('library-add').click();
  await addModelInSheet(page, [example('threshold_seg.onnx'), thresholdAs({ name: 'Liver', version: '1.0', modality: 'CT' }, 'liver-ct.json')]);

  await switchProfile(page, { create: 'Reader2' });
  await page.evaluate(() => void (window.location.hash = '#/library/models'));
  await library(page).getByTestId('library-add').click();
  await addModelInSheet(page, [example('threshold_seg.onnx'), thresholdAs({ name: 'Liver', version: '2.0', modality: 'MR' }, 'liver-mr.json')]);

  // Back in Local, the picker lists Liver 1.0 and loads it with Local's manifest (CT), not Reader2's.
  await switchProfile(page, { open: 'Local' });
  await page.evaluate(() => void (window.location.hash = '#/review/radiology/run'));
  const picker = page.getByTestId('radiology-run-picker');
  await picker.getByTestId('run-picker-model').filter({ hasText: 'Liver' }).click();
  await expect(picker.locator('[aria-current="true"]')).toContainText('Liver 1.0');
  await expect(picker).toContainText(/Modality\s*CT/);

  // And Reader2 still runs its own (MR).
  await switchProfile(page, { open: 'Reader2' });
  await page.evaluate(() => void (window.location.hash = '#/review/radiology/run'));
  await picker.getByTestId('run-picker-model').filter({ hasText: 'Liver' }).click();
  await expect(picker.locator('[aria-current="true"]')).toContainText('Liver 2.0');
  await expect(picker).toContainText(/Modality\s*MR/);
  expect(errors).toEqual([]);
});

test('an older entry whose shared sidecar is another profile’s manifest asks for its settings, and does not take them', async ({ page }) => {
  const errors = watchErrors(page);
  page.on('dialog', (d) => void d.accept());
  // Reader2 adds the file as Liver 2.0 MR first, so the shared sidecar holds Reader2's manifest.
  await page.goto('/#/library/models');
  await switchProfile(page, { create: 'Reader2' });
  await page.evaluate(() => void (window.location.hash = '#/library/models'));
  await library(page).getByTestId('library-add').click();
  await addModelInSheet(page, [example('threshold_seg.onnx'), thresholdAs({ name: 'Liver', version: '2.0', modality: 'MR' }, 'liver-mr.json')]);
  await switchProfile(page, { open: 'Local' });
  await page.evaluate(() => void (window.location.hash = '#/library/models'));
  await library(page).getByTestId('library-add').click();
  await addModelInSheet(page, [example('threshold_seg.onnx'), thresholdAs({ name: 'Liver', version: '1.0', modality: 'CT' }, 'liver-ct.json')]);

  // Local's entry as written before entries kept their manifest.
  const localEntry = () =>
    page.evaluate(() => {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i)!;
        if (!k.startsWith('tamias.registry.v1')) continue;
        const list = JSON.parse(localStorage.getItem(k)!) as { name: string; version: string; manifest?: { version: string; modality: string } }[];
        const e = list.find((x) => x.name === 'Liver' && x.version === '1.0');
        if (e) return { key: k, manifest: e.manifest ?? null };
      }
      return null;
    });
  const key = (await localEntry())!.key;
  await page.evaluate((k) => {
    const list = JSON.parse(localStorage.getItem(k)!) as Record<string, unknown>[];
    localStorage.setItem(k, JSON.stringify(list.map(({ manifest: _m, ...e }) => e)));
  }, key);
  expect((await localEntry())!.manifest).toBeNull();
  await page.reload();

  // Choosing it does not load Reader2's MR settings: the sheet opens with the file, asking for its manifest.
  await page.evaluate(() => void (window.location.hash = '#/review/radiology/run'));
  const picker = page.getByTestId('radiology-run-picker');
  await picker.getByTestId('run-picker-model').filter({ hasText: 'Liver' }).click();
  const sheet = addModelSheet(page);
  await expect(sheet.getByTestId('model-confirm-note')).toContainText('This model’s settings need to be confirmed for this profile.');
  await expect(sheet.getByRole('list', { name: 'Chosen files' })).toContainText('Liver.onnx');
  await expect(picker).not.toContainText(/Modality\s*MR/);
  expect((await localEntry())!.manifest).toBeNull();

  // Confirming with Local's manifest loads it as Local added it, and keeps it.
  await dropFiles(sheet.getByTestId('model-dropzone'), [thresholdAs({ name: 'Liver', version: '1.0', modality: 'CT' }, 'liver-ct.json')]);
  await expect(sheet.getByTestId('add-model-save')).toHaveText('Add to Library', { timeout: 30_000 });
  await sheet.getByTestId('add-model-save').click();
  await expect(sheet).toBeHidden();
  await expect(picker.locator('[aria-current="true"]')).toContainText('Liver 1.0');
  await expect(picker).toContainText(/Modality\s*CT/);
  expect((await localEntry())!.manifest).toMatchObject({ version: '1.0', modality: 'CT' });
  expect(errors).toEqual([]);
});

test('adding a file again says what it replaces, and keeps its date and notes', async ({ page }) => {
  await page.goto('/#/library/models');
  await library(page).getByTestId('library-add').click();
  const sheet = addModelSheet(page);
  await dropFiles(sheet.getByTestId('model-dropzone'), [example('threshold_seg.onnx'), thresholdAs({ name: 'Liver', version: '1.0' }, 'a.json')]);
  await expect(sheet.getByTestId('add-model-save')).toHaveText('Add to Library', { timeout: 30_000 });
  await expect(sheet.getByTestId('model-already')).toHaveCount(0);
  await sheet.getByRole('button', { name: /Model card details/ }).click();
  await sheet.getByLabel('Intended use').fill('Liver lesions in adults');
  await sheet.getByTestId('add-model-save').click();
  await expect(sheet).toBeHidden();

  await library(page).getByTestId('library-add').click();
  await dropFiles(sheet.getByTestId('model-dropzone'), [example('threshold_seg.onnx'), thresholdAs({ name: 'Liver v2', version: '2.0' }, 'b.json')]);
  await expect(sheet.getByTestId('model-already')).toHaveText('Already in Library as Liver 1.0. Adding replaces its name and version.');
  await sheet.getByTestId('add-model-save').click();
  await expect(sheet).toBeHidden();

  const rows = library(page).getByTestId('library-row');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Liver v2');
  await library(page).getByRole('button', { name: 'Liver v2' }).click();
  await details(page).getByRole('button', { name: 'Intended use and limitations' }).click();
  await expect(details(page)).toContainText('Liver lesions in adults');
});

test('the example model loads again from the picker after another model', async ({ page }) => {
  test.setTimeout(240_000);
  const errors = watchErrors(page);
  await page.goto('/#/review/radiology/open');
  await waitForViewer(page);
  await page.getByRole('radio', { name: 'Examples' }).click();
  await page.getByRole('button', { name: 'Open the example' }).click();
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('synthetic_ct.nii.gz', { timeout: 120_000 });
  await page.getByRole('button', { name: 'Run the example model' }).click();
  const frame = await ohifFrame(page);
  await expect(frame.getByText('over_150_HU').first()).toBeVisible({ timeout: 120_000 });

  await page.getByRole('tab', { name: 'Run' }).click();
  const picker = page.getByTestId('radiology-run-picker');
  await expect(picker.locator('[aria-current="true"]')).toContainText('Example model: threshold demo');
  await addModelInReview(page, [example('liver_vessel_band.onnx'), example('liver_vessel_band.json')]);
  await expect(picker.locator('[aria-current="true"]')).toContainText('Liver Vessel Band-Pass');

  // Back to the example: it comes with the app, so it loads without its file in browser storage.
  await picker.getByTestId('run-picker-model').filter({ hasText: 'Example model: threshold demo' }).click();
  await expect(picker.locator('[aria-current="true"]')).toContainText('Example model: threshold demo');
  await expect(addModelSheet(page)).toBeHidden();
  await expect(picker.getByText(/Could not load|not in this browser/)).toHaveCount(0);

  await page.evaluate(() => void (window.location.hash = '#/library/models'));
  await library(page).getByRole('button', { name: 'Example model: threshold demo' }).click();
  await expect(details(page)).toContainText(/Stored\s*(Comes with the app|Browser storage on this device)/);
  await expect(details(page)).not.toContainText('Not on this device');
  expect(errors).toEqual([]);
});

test('a model added anyway that cannot start says so plainly', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('/#/review/radiology/open');
  await waitForViewer(page);
  await page.getByRole('radio', { name: 'Examples' }).click();
  await page.getByRole('button', { name: 'Open the example' }).click();
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('synthetic_ct.nii.gz', { timeout: 120_000 });
  await page.getByRole('tab', { name: 'Run' }).click();
  const manifest = JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8')) as Record<string, unknown>;
  delete manifest.sha256;
  manifest.name = 'Broken model';
  await addModelInReview(page, [
    { name: 'broken.onnx', base64: Buffer.from('this is not an ONNX model').toString('base64') },
    { name: 'broken.json', base64: Buffer.from(JSON.stringify(manifest)).toString('base64') },
  ]);
  await page.getByRole('button', { name: 'Run model on this series' }).click();
  const alert = page.getByRole('alert', { name: 'Errors' });
  await expect(alert.getByText('This model could not be started. Library › Details lists the problems found.', { exact: true })).toBeVisible({
    timeout: 60_000,
  });
  // The runtime's own error stays behind "Details".
  await expect(alert.getByText(/Inference failed/)).toBeHidden();
});
