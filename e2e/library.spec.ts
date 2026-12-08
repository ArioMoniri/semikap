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

// ---------------------------------------------------------------- Datasets

interface Dcmjs {
  data: {
    DicomMetaDictionary: { denaturalizeDataset(ds: Record<string, unknown>): Record<string, unknown> };
    DicomDict: new (meta: Record<string, unknown>) => { dict: Record<string, unknown>; write(): ArrayBuffer };
  };
}

/** A small Part-10 file with the given attributes (no pixel data). */
async function dicomFile(name: string, attrs: Record<string, unknown>) {
  const dcmjs = (await import('dcmjs')) as unknown as Dcmjs;
  const meta = {
    FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
    MediaStorageSOPClassUID: String(attrs.SOPClassUID),
    MediaStorageSOPInstanceUID: `${String(attrs.SeriesInstanceUID)}.${name.length}`,
    TransferSyntaxUID: '1.2.840.10008.1.2.1',
    ImplementationClassUID: '1.2.3',
  };
  const dict = new dcmjs.data.DicomDict(dcmjs.data.DicomMetaDictionary.denaturalizeDataset(meta));
  dict.dict = dcmjs.data.DicomMetaDictionary.denaturalizeDataset(attrs);
  return { name, mimeType: 'application/dicom', buffer: Buffer.from(dict.write()) };
}

const datasetsPage = (page: Page) => page.getByRole('region', { name: 'Datasets', exact: true });

test.describe('Datasets', () => {
  test('empty state, the example set with 1 case, Details on selection, Esc closes it', async ({ page, context, baseURL }) => {
    const external = await blockOtherOrigins(context, new URL(baseURL!).origin);
    const errors = watchErrors(page);
    await page.goto('/#/library/models');
    // Library has a page list: Models and Datasets.
    await page.getByRole('navigation', { name: 'Library' }).getByRole('button', { name: /^Datasets/ }).click();
    await expect(page).toHaveURL(/#\/library\/datasets$/);
    const region = datasetsPage(page);
    await expect(region.getByRole('heading', { level: 1, name: 'Datasets' })).toBeVisible();
    await expect(region.getByText('No datasets yet')).toBeVisible();

    await region.getByRole('button', { name: 'Use the example set' }).click();
    const row = region.getByTestId('dataset-row');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Example: synthetic CT');
    await expect(row.getByRole('cell').nth(1)).toHaveText('1');
    await expect(row).toContainText('Example');

    await row.getByRole('button', { name: 'Example: synthetic CT' }).click();
    await expect(row.getByRole('button', { name: 'Example: synthetic CT' })).toHaveAttribute('aria-current', 'true');
    const info = details(page).getByTestId('dataset-details');
    await expect(info).toContainText('1 case');
    await expect(info).toContainText(/Version [0-9a-f]{6} · 1 case/);
    await expect(info).toContainText('Case list fingerprint');
    await expect(info).toContainText('ABDOMEN');
    await page.keyboard.press('Escape');
    await expect(info).toHaveCount(0);
    await expect(row.getByRole('button', { name: 'Example: synthetic CT' })).toBeFocused();

    // The page survives a reload; the address is its own.
    await page.reload();
    await expect(datasetsPage(page).getByTestId('dataset-row')).toHaveCount(1);
    expect(external).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('add a folder of cases: headers read here, a preview, a typed name; export keeps year and month; delete asks', async ({ page }) => {
    const errors = watchErrors(page);
    const ct = {
      SOPClassUID: '1.2.840.10008.5.1.4.1.1.2',
      StudyInstanceUID: '1.2.826.0.1.1',
      SeriesInstanceUID: '1.2.826.0.1.1.1',
      Modality: 'CT',
      BodyPartExamined: 'CHEST',
      StudyDate: '20240311',
      Manufacturer: 'Siemens',
      ManufacturerModelName: 'Force',
      Rows: 64,
      Columns: 64,
      PatientIdentityRemoved: 'YES',
    };
    const mr = {
      SOPClassUID: '1.2.840.10008.5.1.4.1.1.4',
      StudyInstanceUID: '1.2.826.0.1.1',
      SeriesInstanceUID: '1.2.826.0.1.1.2',
      Modality: 'MR',
      StudyDate: '20240612',
      Rows: 32,
      Columns: 32,
      PatientName: 'Doe^Jane',
      PatientID: 'MRN77',
    };
    const seg = {
      SOPClassUID: '1.2.840.10008.5.1.4.1.1.66.4',
      StudyInstanceUID: '1.2.826.0.1.1',
      SeriesInstanceUID: '1.2.826.0.1.1.3',
      Modality: 'SEG',
      ReferencedSeriesSequence: [{ SeriesInstanceUID: '1.2.826.0.1.1.1', ReferencedInstanceSequence: [] }],
    };
    await page.goto('/#/library/datasets');
    await datasetsPage(page).getByTestId('datasets-add').click();
    const sheet = page.getByRole('dialog', { name: 'Add a dataset' });
    await expect(sheet).toBeVisible();
    await sheet.getByTestId('dataset-files').setInputFiles([
      await dicomFile('ct1.dcm', { ...ct, InstanceNumber: 1 }),
      await dicomFile('ct2.dcm', { ...ct, InstanceNumber: 2 }),
      await dicomFile('mr1.dcm', mr),
      await dicomFile('seg.dcm', seg),
      { name: 'readme.txt', mimeType: 'text/plain', buffer: Buffer.from('not dicom') },
    ]);
    const preview = sheet.getByTestId('dataset-preview');
    await expect(preview).toContainText('2 cases, 1 with a reference');
    await expect(preview).toContainText('CT 1, MR 1');
    await expect(preview).toContainText('1 case not flagged as de-identified');
    await expect(preview).toContainText('1 file skipped');
    await expect(preview).toContainText('Pixel data is not stored');
    // The name is typed, never taken from a folder; Add waits for it.
    const name = sheet.getByTestId('dataset-name');
    await expect(name).toHaveValue('');
    await expect(sheet.getByTestId('dataset-save')).toBeDisabled();
    await name.fill('Chest and brain');
    await sheet.getByTestId('dataset-save').click();
    await expect(sheet).toBeHidden();

    const row = datasetsPage(page).getByTestId('dataset-row').filter({ hasText: 'Chest and brain' });
    await expect(row).toContainText('DICOM folder');
    await expect(row.getByRole('cell').nth(1)).toHaveText('2');
    await expect(row).toContainText('1 of 2');
    // Saved: it opens in Details.
    const info = details(page).getByTestId('dataset-details');
    await expect(info).toContainText('Chest and brain');
    await expect(info).toContainText('Mar 2024 to Jun 2024');
    await expect(info).toContainText('Identifying attributes');

    const download = page.waitForEvent('download');
    await info.getByTestId('dataset-export').click();
    const text = readFileSync(await (await download).path(), 'utf8');
    expect(text).toContain(',2024-03,');
    for (const phi of ['20240311', 'Doe', 'MRN77', 'ct1.dcm', '1.2.826.0.1.1.1', 'Chest and brain']) expect(text).not.toContain(phi);

    await info.getByTestId('dataset-delete').click();
    const confirm = page.getByRole('alertdialog', { name: 'Delete Chest and brain?' });
    await confirm.getByRole('button', { name: 'Delete' }).click();
    await expect(datasetsPage(page).getByText('No datasets yet')).toBeVisible();
    // The list is empty: focus goes to the Add button.
    await expect(datasetsPage(page).getByTestId('datasets-add')).toBeFocused();
    expect(errors).toEqual([]);
  });

  test('an older saved dataset that cannot be read is left alone, the page says so, and the example still works', async ({ page }) => {
    const errors = watchErrors(page);
    const broken = JSON.stringify({
      schema: 'tamias.dicomdataset.v1',
      builtAt: '2026-01-02T03:04:05.000Z',
      manifest: { schema: 'tamias.dataset.v1', name: 'PATIENT_FOLDER', task: 'segmentation', cases: [] },
      derivedObjects: 0,
      skipped: {},
    });
    await page.addInitScript((v) => {
      if (!sessionStorage.getItem('seeded')) {
        localStorage.setItem('tamias.dicomdataset.v1__u_local-default', v);
        sessionStorage.setItem('seeded', '1');
      }
    }, broken);
    await page.goto('/#/library/datasets');
    const region = datasetsPage(page);
    await expect(region.getByText('An older saved dataset could not be read. It was left as it is.')).toBeVisible();
    await expect(region.getByText('No datasets yet')).toHaveCount(0);
    await region.getByRole('button', { name: 'Use the example set' }).click();
    await expect(region.getByTestId('dataset-row')).toHaveCount(1);
    await expect(region.getByText('An older saved dataset could not be read. It was left as it is.')).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('tamias.dicomdataset.v1__u_local-default'))).toBe(broken);
    expect(errors).toEqual([]);
  });

  test('the dataset Evaluate kept before the update is in the list, unchanged', async ({ page }) => {
    const stored = {
      schema: 'tamias.dicomdataset.v1',
      builtAt: '2026-01-02T03:04:05.000Z',
      manifest: {
        schema: 'tamias.dataset.v1',
        name: 'PATIENT_FOLDER',
        task: 'segmentation',
        cases: [
          { caseId: 's-0123456789ab', imageName: 's-0123456789ab', referenceLabelName: 's-0123456789ab-SEG', groundTruthAvailable: true, modality: 'CT' },
          { caseId: 's-ba9876543210', imageName: 's-ba9876543210', groundTruthAvailable: false, modality: 'MR' },
        ],
      },
      derivedObjects: 1,
      skipped: {},
    };
    await page.addInitScript((v) => localStorage.setItem('tamias.dicomdataset.v1__u_local-default', v), JSON.stringify(stored));
    await page.goto('/#/library/manifest');
    await expect(page).toHaveURL(/#\/library\/datasets$/);
    const row = datasetsPage(page).getByTestId('dataset-row');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Dataset from Evaluate');
    await expect(row).not.toContainText('PATIENT_FOLDER');
    await expect(row.getByRole('cell').nth(1)).toHaveText('2');
    await expect(row).toContainText('1 of 2');
    await expect(row).toContainText('2026-01-02');
    await row.getByRole('button', { name: 'Dataset from Evaluate' }).click();
    await details(page).getByRole('button', { name: 'History' }).click();
    await expect(details(page).getByRole('list', { name: 'History' })).toContainText('Moved here from Evaluate › Analysis');
  });

  test('"Add a dataset…" in the palette opens the sheet on its folder button', async ({ page }) => {
    await page.goto('/#/home');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    const field = palette.getByRole('combobox', { name: 'Search or run a command' });
    await expect(async () => {
      if (!(await palette.isVisible())) await page.keyboard.press('Control+K');
      await expect(field).toBeFocused({ timeout: 1000 });
    }).toPass();
    await field.fill('add a dataset');
    await page.keyboard.press('Enter');
    const sheet = page.getByRole('dialog', { name: 'Add a dataset' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('button', { name: /Choose a folder/ })).toBeFocused();
  });
});
