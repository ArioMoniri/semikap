import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { addModelSheet } from './fixtures/ohif';

/**
 * Model catalogue (#192): Library › Add a model › Download lists the pinned
 * nnU-Net liver models next to the foundation models. Every file comes from
 * huggingface.co at the pinned revision and is checked against the size and
 * SHA-256 the catalogue pins before anything is kept. The 124 MB networks are
 * not fetched here: the manifest is the published one (a fixture with the
 * pinned bytes), and a network of the wrong size is refused.
 */

const library = (page: Page) => page.getByRole('main', { name: 'Library' });

const REPO = 'Aralario/tamias-zenodo-liver-models';
const REVISION = '598a7a5b680f730105c6e74c5f53f58a77b53c6e';
const ENS5_MANIFEST = readFileSync('e2e/fixtures/catalogue/nnunet_liver_lits_ens5.json');
// Small, untrained network: the wrong size for any catalogue entry.
const SMALL_ONNX = readFileSync('tests/fixtures/onnx/ens_fold0.onnx');

test.use({ serviceWorkers: 'block' });

test('the 5-fold ensemble: summary shown, a network of the wrong size refused, nothing kept', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const hub: string[] = [];
  const other: string[] = [];
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (!/^(https?|wss?):$/.test(url.protocol) || url.origin === origin) return route.continue();
    if (url.hostname !== 'huggingface.co') {
      other.push(url.href);
      return route.abort('internetdisconnected');
    }
    hub.push(url.pathname);
    const headers = { 'access-control-allow-origin': '*', 'content-type': 'application/octet-stream' };
    if (url.pathname.endsWith('/nnunet_liver_lits_ens5.json')) return route.fulfill({ status: 200, headers, body: ENS5_MANIFEST });
    if (url.pathname.endsWith('.onnx')) return route.fulfill({ status: 200, headers, body: SMALL_ONNX });
    return route.fulfill({ status: 404, headers, body: '' });
  });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto('/#/library/models');
  await expect(library(page).getByText('No models yet')).toBeVisible();
  await library(page).getByTestId('library-add').click();
  const sheet = addModelSheet(page);
  await expect(sheet).toBeVisible();
  await sheet.getByRole('radio', { name: 'Download' }).click();

  const select = sheet.getByTestId('foundation-recommended');
  await expect(select.locator('optgroup[label="Segmentation (catalogue)"] option')).toHaveCount(2);
  await select.selectOption('catalogue:nnunet_liver_lits_ens5');
  const summary = sheet.getByTestId('catalogue-summary');
  await expect(summary).toContainText('5 models');
  await expect(summary).toContainText('research only');
  await expect(summary).toContainText('CC-BY-4.0');
  await expect(summary).toContainText('checks every file against the size and SHA-256');
  await expect(summary.getByRole('link', { name: 'Original weights' })).toHaveAttribute('href', /^https:\/\/zenodo\.org\//);
  // Nothing is fetched until the download is asked for.
  expect(hub).toEqual([]);

  await sheet.getByTestId('catalogue-download').click();
  await expect(sheet.getByText(/is 843 bytes, not the 124809221 the catalogue pins; it was not kept\./)).toBeVisible();
  await expect(sheet.getByTestId('catalogue-download')).toBeEnabled();

  // Only huggingface.co, only the pinned repository and revision: the manifest, then the first network.
  expect(other).toEqual([]);
  expect(hub).toEqual([
    `/${REPO}/resolve/${REVISION}/nnunet_liver_lits_ens5.json`,
    `/${REPO}/resolve/${REVISION}/nnunet_liver_lits.onnx`,
  ]);

  // Nothing was added.
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  await expect(sheet).toBeHidden();
  await expect(library(page).getByText('No models yet')).toBeVisible();
  expect(errors).toEqual([]);
});

test('an ensemble manifest chosen from files is refused: it comes from Download', async ({ page }) => {
  await page.goto('/#/library/models');
  await library(page).getByTestId('library-add').click();
  const sheet = addModelSheet(page);
  await expect(sheet).toBeVisible();
  await sheet.getByTestId('model-files').setInputFiles(['e2e/fixtures/catalogue/nnunet_liver_lits_ens5.json', 'tests/fixtures/onnx/ens_fold0.onnx']);
  await expect(sheet.getByText('This is an ensemble of several models. Add it from Add a model › Download.')).toBeVisible();
  await expect(sheet.getByTestId('add-model-save')).toBeDisabled();
});
