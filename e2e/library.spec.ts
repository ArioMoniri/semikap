import { readFileSync } from 'node:fs';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { addModelInSheet, addModelSheet, dropFiles, example, waitForViewer, type DropFile } from './fixtures/ohif';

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
  await expect(setup.getByRole('combobox', { name: 'Results to compare' })).toHaveValue('segmentation-results.csv');
  await setup.getByRole('button', { name: /^Next: choose the models/ }).click();
  await setup.getByRole('checkbox', { name: /^nnUNet-3d/ }).check();
  await setup.getByRole('checkbox', { name: /^UNet-baseline/ }).check();
  await setup.getByRole('button', { name: /^Next: review and run/ }).click();
  await setup.getByRole('button', { name: /^Run comparison/ }).click();
  await expect(page).toHaveURL(/#\/evaluate\/cmp-[a-z0-9]+$/);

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
